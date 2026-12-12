using System.Net;
using System.Net.Sockets;

namespace SomosCotorra.Gateway.Tests.Support;

public static class Ports
{
    /// <summary>Un puerto libre en 127.0.0.1 (se abre y se cierra un listener); sirve para un destino caído.</summary>
    public static int Free()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        try { return ((IPEndPoint)listener.LocalEndpoint).Port; }
        finally { listener.Stop(); }
    }
}
