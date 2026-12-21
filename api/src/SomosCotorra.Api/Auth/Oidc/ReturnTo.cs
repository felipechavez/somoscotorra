namespace SomosCotorra.Api.Auth.Oidc;

/// <summary>Destino de la redirección tras entrar. Solo rutas relativas del propio sitio: nunca una redirección abierta.</summary>
public static class ReturnTo
{
    public const int MaxLength = 512;

    /// <summary>Devuelve <paramref name="raw"/> si es una ruta relativa segura; si no, <c>/</c>.</summary>
    public static string Normalize(string? raw)
    {
        if (string.IsNullOrEmpty(raw) || raw.Length > MaxLength) return "/";
        if (raw[0] != '/') return "/";
        // «//host» y «/\host» los interpreta el navegador como otro origen.
        if (raw.Length > 1 && (raw[1] == '/' || raw[1] == '\\')) return "/";
        // Sin saltos de línea ni caracteres de control (división de cabeceras) ni barras invertidas.
        if (raw.Any(c => char.IsControl(c) || c == '\\')) return "/";
        return raw;
    }

    /// <summary>Añade un parámetro de consulta (sin duplicar el separador) a un destino ya normalizado.</summary>
    public static string WithQuery(string returnTo, string key, string value)
    {
        var fragment = string.Empty;
        var hash = returnTo.IndexOf('#');
        if (hash >= 0) { fragment = returnTo[hash..]; returnTo = returnTo[..hash]; }
        var separator = returnTo.Contains('?') ? '&' : '?';
        return $"{returnTo}{separator}{Uri.EscapeDataString(key)}={Uri.EscapeDataString(value)}{fragment}";
    }
}
