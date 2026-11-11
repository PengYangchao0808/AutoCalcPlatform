"use strict";
module.exports.register = async function (h) {
  const { test, assertEq, makeSandbox, loadScript } = h;
  await test("classic result link carries exact task, project and attempt", () => {
    const s = makeSandbox({ URLSearchParams });
    loadScript("js/shell/result-tools.js", s);
    assertEq(s.ACPResultTools.classicUrl({ jobId: "job/a", attempt: 3 }, "p"), "/?job=job%2Fa&view=energy&attempt=3&project=p");
    s.ACPShell = { env: { apiBase: () => "https://controller.example/api/v1" } };
    assertEq(s.ACPResultTools.classicUrl({ jobId: "a", attempt: 2 }), "https://controller.example/?job=a&view=energy&attempt=2");
  });
  await test("energy export preserves series units, method and nulls without deriving relative energy", () => {
    const s = makeSandbox(); loadScript("js/shell/result-tools.js", s);
    const text = s.ACPResultTools.energyCsv({provenance:{energySource:{series:[{id:"e",kind:"electronic",method_ref:"m1"}]}},series:[
      {id:"e",label:"Electronic",unit:"Ha",points:[{x:0,y:-123.4},{x:1,y:null}]},
      {id:"g",label:"Gibbs",unit:"kJ/mol",points:[{x:0,y:5}]}
    ]}, {jobId:"j",attempt:2});
    const rows=text.split("\n");
    assertEq(rows.length,4);
    h.assert(rows[1].includes('"electronic","Ha","m1","0","-123.4"'));
    h.assert(rows[2].includes('"electronic","Ha","m1","1",""'));
    h.assert(rows[3].includes('"Gibbs","","kJ/mol","","0","5"'), "unknown energy kind/method remain missing");
  });

  await test("download writes exactly the selected source bytes and releases the object URL", () => {
    let blob, clicked, removed=false, revoked;
    const s=makeSandbox({
      Blob: class { constructor(parts, options){this.parts=parts;this.type=options.type;} },
      URL:{createObjectURL(value){blob=value;return "blob:scoped";},revokeObjectURL(value){revoked=value;}},
      document:{body:{appendChild(){}},createElement(){return {click(){clicked=[this.href,this.download];},remove(){removed=true;}};}},
      setTimeout(fn){fn();}
    });
    loadScript("js/shell/result-tools.js",s);
    s.ACPResultTools.download("chosen.json",'{"project":"p","attempt":3}',"application/json");
    assertEq(blob.parts,['{"project":"p","attempt":3}']); assertEq(blob.type,"application/json");
    assertEq(clicked,["blob:scoped","chosen.json"]); assertEq(removed,true); assertEq(revoked,"blob:scoped");
  });

};
