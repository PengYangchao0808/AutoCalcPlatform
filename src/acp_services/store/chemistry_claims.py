"""Persistent chemistry claims (ACP3 A-PR6) — versioned, CAS-guarded statements.

A chemistry *claim* is a user/agent/imported statement about a relation between
already-persisted network endpoints (species, structure versions, task
attempts) plus its evidence references and a conclusion.  It is **not** an
execution fact: writing a claim never creates a task, never advances a job and
never marks a computation as scientifically supported (contract
``ACP_Chemistry_Network_Contract_20261103.md`` §11).

Table (migration ``030``):

    chemistry_claims           — (project_id, claim_id) → revision + payload
    chemistry_claim_revisions  — append-only audit of every stored revision

Design rules:

* **Optimistic CAS only** — every update carries the observed ``revision`` and
  the write is one guarded ``UPDATE``; a stale caller gets a typed
  :class:`ChemistryClaimRevisionConflict` and never overwrites a newer claim.
* **Idempotent create** — ``(project_id, idempotency_key)`` is unique at the DB
  level.  Replaying the same key with the same body returns the original claim;
  the same key with a different body is a typed
  :class:`ChemistryClaimIdempotencyConflict`, never a second row.
* **Read-only is side-effect free** — :meth:`ChemistryClaimStore.get`,
  :meth:`ChemistryClaimStore.list_for_project` and
  :meth:`ChemistryClaimStore.find_by_idempotency_key` never create a table and
  never write; a database without the tables answers "no claims" so the graph
  GET stays cache-only (contract §5 / §11.5).
* **No ``acp`` import** — this module is part of ``acp_services`` (one-way
  dependency, ANTI #29).  It opens its own SQLite connection, like the other
  store modules.

The payload is opaque to this store: it is stored as canonical JSON so an
idempotency replay can be compared byte for byte.  Validation of the claim body
(verbs, conclusion enum, refs) belongs to the HTTP adapter that owns the wire
contract.
"""

from __future__ import annotations

import json
import logging
import sqlite3
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from acp_services.runtime.helpers import utc_now_iso as _utc_now_iso

logger = logging.getLogger(__name__)

TABLE = "chemistry_claims"
"""Table holding one current revision per ``(project_id, claim_id)``."""

REVISIONS_TABLE = "chemistry_claim_revisions"
"""Append-only audit table (one row per stored revision)."""

_COLUMNS: tuple[str, ...] = (
    "project_id",
    "claim_id",
    "revision",
    "payload_json",
    "status",
    "relation_kind",
    "source",
    "idempotency_key",
    "created_at",
    "updated_at",
)

_SELECT_COLUMNS = ", ".join(_COLUMNS)

#: Default page size for :meth:`ChemistryClaimStore.list_for_project`.
_LIST_LIMIT = 500


class ChemistryClaimNotFoundError(LookupError):
    """Unknown claim, or a claim owned by another project (no existence leak)."""

    def __init__(self, claim_id: str) -> None:
        super().__init__(f"chemistry claim not found: {claim_id}")
        self.claim_id = claim_id


class ChemistryClaimRevisionConflict(RuntimeError):
    """The caller's ``expected_revision`` is not the stored revision."""

    def __init__(self, expected_revision: int, current_revision: int) -> None:
        super().__init__(
            "chemistry claim revision conflict: "
            f"expected {expected_revision}, current {current_revision}"
        )
        self.expected_revision = int(expected_revision)
        self.current_revision = int(current_revision)


class ChemistryClaimIdempotencyConflict(RuntimeError):
    """The same ``(project_id, idempotency_key)`` was used for another body."""

    def __init__(self, idempotency_key: str) -> None:
        super().__init__(
            f"chemistry claim idempotency key reused with a different claim: {idempotency_key}"
        )
        self.idempotency_key = idempotency_key


def _payload_text(claim: Mapping[str, Any]) -> str:
    """Return the canonical JSON text used for storage and replay comparison."""
    return json.dumps(dict(claim), sort_keys=True, ensure_ascii=True, separators=(",", ":"))


class ChemistryClaimStore:
    """SQLite-backed claim authority over the jobs database.

    ``db_path`` is the same database the Controller uses for jobs/identities;
    no second database or authority is created.  Schema creation is deferred to
    the first write (``create`` / ``update_cas``) so a read-only caller — the
    chemistry graph GET — can point at it without touching DDL.
    """

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)

    # -- connection / schema ------------------------------------------------
    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=5000")
        return conn

    def _connect_readonly(self) -> sqlite3.Connection | None:
        """Open a strictly read-only connection (``None`` when the DB is absent).

        Used by the graph GET's claim read only: the read surface must not be
        able to create, migrate or write anything (contract §5).  The DB always
        exists once the controller runs; a missing file simply means "no claims".
        """
        if not self.db_path.is_file():
            return None
        conn = sqlite3.connect(self.db_path.as_uri() + "?mode=ro", uri=True, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=5000")
        return conn

    def _ensure_schema(self) -> None:
        """Apply the additive migration (idempotent) before the first write."""
        from acp_services.store.migrations import migrate

        migrate(self.db_path)

    @staticmethod
    def _table_present(conn: sqlite3.Connection) -> bool:
        row = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            (TABLE,),
        ).fetchone()
        return row is not None

    # -- row mapping --------------------------------------------------------
    @staticmethod
    def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
        data: dict[str, Any] = {name: row[name] for name in _COLUMNS}
        data["revision"] = int(data["revision"] or 0)
        try:
            data["claim"] = json.loads(data["payload_json"] or "{}")
        except ValueError:
            # A corrupt body is reported as an empty claim, never invented here;
            # the stored bytes stay untouched for reconciliation.
            logger.warning("chemistry claim %s has an unreadable payload", data["claim_id"])
            data["claim"] = {}
        return data

    def _select_one(
        self,
        conn: sqlite3.Connection,
        where: str,
        params: tuple[Any, ...],
    ) -> dict[str, Any] | None:
        row = conn.execute(
            f"SELECT {_SELECT_COLUMNS} FROM {TABLE} WHERE {where}",
            params,
        ).fetchone()
        return None if row is None else self._row_to_dict(row)

    # -- create -------------------------------------------------------------
    def create(
        self,
        *,
        project_id: str,
        claim_id: str,
        claim: Mapping[str, Any],
        status: str,
        relation_kind: str,
        source: str,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        """Persist revision ``1`` of a claim, honouring ``idempotency_key``.

        Args:
            project_id: Owning project (part of the primary key).
            claim_id: Server-generated claim id.
            claim: Claim body, stored as canonical JSON.
            status: Denormalised conclusion (``supported``/``refuted``/...).
            relation_kind: Denormalised relation (``verified_relation``/``hypothesis``).
            source: Denormalised provenance (``manual``/``agent``/``imported``).
            idempotency_key: Optional client key, unique per project.

        Returns:
            The stored row (the *existing* one when the key replays).

        Raises:
            ChemistryClaimIdempotencyConflict: Same key, different body.
        """
        self._ensure_schema()
        payload_text = _payload_text(claim)
        key = (idempotency_key or "").strip() or None
        if key is not None:
            existing = self.find_by_idempotency_key(project_id=project_id, idempotency_key=key)
            if existing is not None:
                return self._replay(existing, key, payload_text)

        now = _utc_now_iso()
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(
                f"INSERT INTO {TABLE} ({_SELECT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    project_id,
                    claim_id,
                    1,
                    payload_text,
                    status,
                    relation_kind,
                    source,
                    key,
                    now,
                    now,
                ),
            )
            conn.execute(
                f"INSERT INTO {REVISIONS_TABLE} "
                "(project_id, claim_id, revision, payload_json, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (project_id, claim_id, 1, payload_text, now),
            )
            conn.commit()
        except sqlite3.IntegrityError:
            # The unique (project_id, idempotency_key) index refused the row: a
            # concurrent writer won the same key.  Replay only the identical body.
            conn.rollback()
            if key is not None:
                existing = self.find_by_idempotency_key(project_id=project_id, idempotency_key=key)
                if existing is not None:
                    return self._replay(existing, key, payload_text)
            raise
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()

        stored = self.get(project_id=project_id, claim_id=claim_id)
        if stored is None:  # pragma: no cover - the row was just committed
            raise ChemistryClaimNotFoundError(claim_id)
        return stored

    @staticmethod
    def _replay(
        existing: Mapping[str, Any],
        idempotency_key: str,
        payload_text: str,
    ) -> dict[str, Any]:
        """Return the original claim, or refuse a different body on the same key."""
        if existing.get("payload_json") != payload_text:
            raise ChemistryClaimIdempotencyConflict(idempotency_key)
        return dict(existing)

    # -- create / update CAS ------------------------------------------------
    def update_cas(
        self,
        *,
        project_id: str,
        claim_id: str,
        expected_revision: int,
        claim: Mapping[str, Any],
        status: str,
        relation_kind: str,
        source: str,
    ) -> dict[str, Any]:
        """CAS one claim revision; a stale ``expected_revision`` changes nothing.

        Args:
            project_id: Owning project (also the cross-project guard).
            claim_id: Claim to update.
            expected_revision: The revision the caller observed.
            claim: Replacement claim body (the full document, not a patch).
            status: New conclusion.
            relation_kind: New relation kind.
            source: Provenance of this revision.

        Returns:
            The stored row at ``expected_revision + 1``.

        Raises:
            ChemistryClaimNotFoundError: Unknown / foreign-project claim.
            ChemistryClaimRevisionConflict: ``expected_revision`` is stale.
        """
        self._ensure_schema()
        payload_text = _payload_text(claim)
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            current = self._select_one(conn, "project_id=? AND claim_id=?", (project_id, claim_id))
            if current is None:
                conn.rollback()
                raise ChemistryClaimNotFoundError(claim_id)
            current_revision = int(current["revision"])
            if current_revision != int(expected_revision):
                conn.rollback()
                raise ChemistryClaimRevisionConflict(expected_revision, current_revision)
            new_revision = current_revision + 1
            now = _utc_now_iso()
            updated = conn.execute(
                f"UPDATE {TABLE} SET revision=?, payload_json=?, status=?, "
                "relation_kind=?, source=?, updated_at=? "
                "WHERE project_id=? AND claim_id=? AND revision=?",
                (
                    new_revision,
                    payload_text,
                    status,
                    relation_kind,
                    source,
                    now,
                    project_id,
                    claim_id,
                    expected_revision,
                ),
            )
            if updated.rowcount != 1:  # pragma: no cover - BEGIN IMMEDIATE serialises writers
                conn.rollback()
                raise ChemistryClaimRevisionConflict(expected_revision, current_revision)
            conn.execute(
                f"INSERT INTO {REVISIONS_TABLE} "
                "(project_id, claim_id, revision, payload_json, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (project_id, claim_id, new_revision, payload_text, now),
            )
            conn.commit()
        except (ChemistryClaimNotFoundError, ChemistryClaimRevisionConflict):
            raise
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()

        stored = self.get(project_id=project_id, claim_id=claim_id)
        if stored is None:  # pragma: no cover - the row was just committed
            raise ChemistryClaimNotFoundError(claim_id)
        return stored

    # -- reads (cache-only: never DDL, never a write) -----------------------
    def get(self, *, project_id: str, claim_id: str) -> dict[str, Any] | None:
        """Return one claim, or ``None`` when unknown/foreign/table-less."""
        conn = self._connect()
        try:
            if not self._table_present(conn):
                return None
            return self._select_one(conn, "project_id=? AND claim_id=?", (project_id, claim_id))
        finally:
            conn.close()

    def list_for_project(
        self, *, project_id: str, limit: int = _LIST_LIMIT, strict: bool = False, offset: int = 0
    ) -> list[dict[str, Any]]:
        """Return a project's claims in deterministic creation order.

        Strictly read-only: a missing database or table answers ``[]`` so the
        chemistry graph GET can never trigger DDL (§5 cache-only).
        """
        page_size = max(1, min(int(limit), 500))
        try:
            conn = self._connect_readonly()
        except sqlite3.Error as exc:
            logger.warning("chemistry claims: read-only open failed: %s", exc)
            if strict:
                raise ValueError("chemistry claim store unavailable") from exc
            return []
        if conn is None:
            return []
        try:
            if not self._table_present(conn):
                return []
            rows = conn.execute(
                f"SELECT {_SELECT_COLUMNS} FROM {TABLE} WHERE project_id=? "
                "ORDER BY created_at ASC, claim_id ASC LIMIT ? OFFSET ?",
                (project_id, page_size, max(0, int(offset))),
            ).fetchall()
            result = [self._row_to_dict(row) for row in rows]
            if strict and any(
                not isinstance(row["claim"], dict) or not row["claim"] for row in result
            ):
                raise ValueError("unreadable chemistry claim payload")
            return result
        except sqlite3.Error as exc:
            logger.warning("chemistry claims: list failed for %s: %s", project_id, exc)
            if strict:
                raise ValueError("chemistry claim read failed") from exc
            return []
        finally:
            conn.close()

    def find_by_idempotency_key(
        self, *, project_id: str, idempotency_key: str
    ) -> dict[str, Any] | None:
        """Return the claim stored under this key, or ``None``."""
        key = (idempotency_key or "").strip()
        if not key:
            return None
        conn = self._connect()
        try:
            if not self._table_present(conn):
                return None
            return self._select_one(
                conn,
                "project_id=? AND idempotency_key=?",
                (project_id, key),
            )
        finally:
            conn.close()


__all__ = [
    "REVISIONS_TABLE",
    "TABLE",
    "ChemistryClaimIdempotencyConflict",
    "ChemistryClaimNotFoundError",
    "ChemistryClaimRevisionConflict",
    "ChemistryClaimStore",
]
