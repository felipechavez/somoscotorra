using Microsoft.Extensions.Logging;

/// <summary>
/// El hosting de ASP.NET Core («Request starting ... ?access_token=...») y YARP («Proxying to http://api/hubs/chat?
/// access_token=...») registran la URL completa en Information, y la URL del hub lleva el JWT en la query. Esas
/// categorías quedan en Warning (los errores del reenvío siguen visibles y no llevan la query).
/// Mismo criterio que RequestLogPrivacy de la API, copiado a propósito: el gateway no referencia la API.
/// </summary>
public static class LogPrivacy
{
    public static readonly string[] Categories =
    [
        "Microsoft.AspNetCore.Hosting.Diagnostics",
        "Yarp.ReverseProxy",
    ];

    /// <summary>
    /// Fija esas categorías (y las que cuelgan de ellas) en Warning para TODOS los proveedores, sea cual sea la
    /// configuración. Una regla específica de proveedor (p. ej. Logging:Console:LogLevel:...) gana a una general,
    /// así que además de la regla general se añade una igual por cada proveedor con reglas propias. Va en un
    /// PostConfigure para ejecutarse después de toda la configuración.
    /// </summary>
    public static void Apply(LoggerFilterOptions filter)
    {
        var providers = filter.Rules.Select(r => r.ProviderName).Where(p => p is not null).Distinct().ToList();
        for (var i = filter.Rules.Count - 1; i >= 0; i--)
            if (Categories.Any(c => IsSameOrChild(filter.Rules[i].CategoryName, c)))
                filter.Rules.RemoveAt(i);

        foreach (var category in Categories)
        {
            filter.Rules.Add(new LoggerFilterRule(null, category, LogLevel.Warning, null));
            foreach (var provider in providers)
                filter.Rules.Add(new LoggerFilterRule(provider, category, LogLevel.Warning, null));
        }
    }

    private static bool IsSameOrChild(string? name, string category) =>
        name is not null && (name == category || name.StartsWith(category + ".", StringComparison.Ordinal));
}
