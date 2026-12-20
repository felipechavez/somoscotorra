using System.Text;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// Reglas de correo de Keycloak 26.8.2 con el perfil de usuario del realm de Cotorra (validador <c>email</c> y longitud máxima
/// 254), para que <c>idp-migrate --dry-run</c> detecte antes de escribir los correos que Keycloak rechazaría y la API aceptó.
/// El modelo sale de probar los casos de <c>KeycloakRealTests</c> contra un Keycloak real, no de la documentación: parte local
/// como «dot-atom» (sin punto inicial, final ni doble) o entre comillas, dominio de etiquetas de hasta 63 caracteres sin guion
/// al principio ni al final, o una IPv4 entre corchetes, y cualquier carácter de U+0080 a U+FFFF donde valen las letras. Al
/// actualizar Keycloak hay que repetir esa prueba. Si Keycloak rechaza un correo que esta regla acepta, la migración lo anota
/// igualmente como «correo-rechazado» al recibir el 400.
/// </summary>
public static class KeycloakEmailRules
{
    public const int MaxLength = 254;
    public const int MaxLocalPartLength = 64;
    public const int MaxLabelLength = 63;

    private const string AtomSymbols = "!#$%&'*+/=?^_`{|}~-";

    public static bool IsAcceptable(string? email)
    {
        if (string.IsNullOrEmpty(email) || email.Length > MaxLength) return false;
        var at = SeparatorIndex(email);
        if (at <= 0 || at > MaxLocalPartLength || at == email.Length - 1) return false;
        return IsLocalPart(email.AsSpan(0, at)) && IsDomain(email.AsSpan(at + 1));
    }

    /// <summary>La arroba que separa: la última fuera de comillas (una parte local entre comillas puede llevar arrobas).</summary>
    private static int SeparatorIndex(string email)
    {
        if (email[0] == '"')
        {
            for (var i = 1; i < email.Length; i++)
            {
                if (email[i] == '\\') { i++; continue; }
                if (email[i] == '"') return i + 1 < email.Length && email[i + 1] == '@' ? i + 1 : -1;
            }
            return -1;
        }
        var first = email.IndexOf('@');
        return first >= 0 && email.IndexOf('@', first + 1) < 0 ? first : -1;
    }

    private static bool IsAtomRune(Rune r) =>
        (r.Value is >= 'a' and <= 'z') || (r.Value is >= 'A' and <= 'Z') || (r.Value is >= '0' and <= '9')
        || (r.Value < 0x80 && AtomSymbols.Contains((char)r.Value)) || r.Value is >= 0x80 and <= 0xFFFF;

    private static bool IsLocalPart(ReadOnlySpan<char> local)
    {
        if (local[0] == '"')
        {
            if (local.Length < 2 || local[^1] != '"') return false;
            for (var i = 1; i < local.Length - 1; i++)
            {
                if (local[i] == '\\') { i++; if (i >= local.Length - 1) return false; continue; }
                if (local[i] == '"') return false;
            }
            return true;
        }
        var previousDot = true; // un punto no puede abrir ni seguir a otro
        foreach (var rune in local.EnumerateRunes())
        {
            if (rune.Value == '.')
            {
                if (previousDot) return false;
                previousDot = true;
                continue;
            }
            if (!IsAtomRune(rune)) return false;
            previousDot = false;
        }
        return !previousDot;
    }

    private static bool IsDomain(ReadOnlySpan<char> domain)
    {
        if (domain[0] == '[') return IsIpLiteral(domain);
        var length = 0;
        var last = default(Rune);
        foreach (var rune in domain.EnumerateRunes())
        {
            if (rune.Value == '.')
            {
                if (length == 0 || last.Value == '-') return false;
                length = 0;
                continue;
            }
            var hyphen = rune.Value == '-';
            var letter = (rune.Value is >= 'a' and <= 'z') || (rune.Value is >= 'A' and <= 'Z') || (rune.Value is >= '0' and <= '9')
                || rune.Value is >= 0x80 and <= 0xFFFF;
            if (!hyphen && !letter) return false;
            if (hyphen && length == 0) return false;
            if (++length > MaxLabelLength) return false;
            last = rune;
        }
        return length > 0 && last.Value != '-';
    }

    private static bool IsIpLiteral(ReadOnlySpan<char> domain)
    {
        if (domain.Length < 3 || domain[^1] != ']') return false;
        var inner = domain[1..^1];
        foreach (var c in inner) if (c is not (>= '0' and <= '9') and not '.') return false;
        return true;
    }
}
