using Microsoft.AspNetCore.Mvc;
using Yarp.ReverseProxy.Forwarder;

/// <summary>
/// Convierte los errores del reenvío (destino caído, tiempo agotado) en un ProblemDetails sin datos internos.
/// Solo actúa cuando el error lo origina el reenvío y la respuesta no ha empezado: las respuestas de la API
/// (incluidos sus 5xx) no se modifican.
/// </summary>
public static class ForwarderErrors
{
    public static async Task Handle(HttpContext context, Func<Task> next)
    {
        await next();

        var error = context.Features.Get<IForwarderErrorFeature>();
        if (error is null || context.Response.HasStarted)
            return;

        // Solo los errores atribuibles a la API (no acepta la conexión, falla o tarda antes de responder).
        // El resto (cuerpo de petición malformado o cortado por el cliente, sin destinos disponibles,
        // cancelaciones, errores a mitad de respuesta) conserva el código que ya puso YARP.
        var (status, title) = error.Error switch
        {
            ForwarderError.RequestTimedOut =>
                (StatusCodes.Status504GatewayTimeout, "Tiempo de espera agotado"),
            ForwarderError.Request or ForwarderError.RequestBodyDestination or ForwarderError.ResponseHeaders
                or ForwarderError.UpgradeRequestDestination =>
                (StatusCodes.Status502BadGateway, "Servicio no disponible"),
            _ => (0, ""),
        };
        if (status == 0)
            return;

        context.Response.Clear();
        context.Response.StatusCode = status;
        await context.Response.WriteAsJsonAsync(
            new ProblemDetails { Status = status, Title = title },
            options: null,
            contentType: "application/problem+json");
    }
}
