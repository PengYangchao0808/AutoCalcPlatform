using System;
using System.Net;
using System.Net.Sockets;

namespace AcpLauncher
{
    internal static class PortAvailability
    {
        /// <summary>
        /// A loopback port with no listener can normally be probed as refused, but
        /// some Windows firewall/sandbox setups silently drop the connection.
        /// Binding the same port is a deterministic second signal: success means
        /// no listener is present; failure means something owns the port and the
        /// launcher must not spawn a duplicate.
        /// </summary>
        public static bool IsBindable(string host, int port)
        {
            TcpListener listener = null;
            try
            {
                IPAddress address = IPAddress.Loopback;
                if (string.Equals(host, "::1", StringComparison.Ordinal))
                {
                    address = IPAddress.IPv6Loopback;
                }
                listener = new TcpListener(address, port);
                listener.ExclusiveAddressUse = true;
                listener.Start();
                return true;
            }
            catch (SocketException)
            {
                return false;
            }
            catch (Exception)
            {
                return false;
            }
            finally
            {
                if (listener != null)
                {
                    try
                    {
                        listener.Stop();
                    }
                    catch (Exception)
                    {
                    }
                }
            }
        }
    }
}
