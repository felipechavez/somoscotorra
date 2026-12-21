using Microsoft.Extensions.Options;
using SomosCotorra.Api.Common;

namespace SomosCotorra.Api.Auth;

/// <summary>
/// Hace que un endpoint solo exista en ciertos modos de autenticación (RF-06): en los demás responde 404 como si no
/// estuviera. El modo se lee de <see cref="AuthOptions.Mode"/>, que no cambia mientras la API está en marcha.
/// </summary>
public sealed class AuthModeFilter(params AuthMode[] allowed) : IEndpointFilter
{
    public ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var mode = context.HttpContext.RequestServices.GetRequiredService<IOptions<AuthOptions>>().Value.Mode;
        return Array.IndexOf(allowed, mode) >= 0
            ? next(context)
            : ValueTask.FromResult<object?>(ApiResults.NotFound());
    }
}

public static class AuthModeFilterExtensions
{
    /// <summary>Limita el endpoint a los modos indicados; en los demás da 404.</summary>
    public static TBuilder RequireAuthMode<TBuilder>(this TBuilder builder, params AuthMode[] allowed)
        where TBuilder : IEndpointConventionBuilder =>
        builder.AddEndpointFilter(new AuthModeFilter(allowed));
}
