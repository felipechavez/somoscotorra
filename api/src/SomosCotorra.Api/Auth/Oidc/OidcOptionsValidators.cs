using Microsoft.Extensions.Options;
using SomosCotorra.Api.Common;

namespace SomosCotorra.Api.Auth.Oidc;

/// <summary>
/// Valida la configuración de OIDC y de la Admin API solo cuando <c>Auth:Mode</c> no es <c>local</c>: en local no hace falta
/// ni que existan (RF-06). Se evalúa al arrancar (ValidateOnStart), con la configuración final.
/// </summary>
internal static class OidcValidation
{
    public static bool Absolute(string value) =>
        Uri.TryCreate(value, UriKind.Absolute, out var u) && u.Scheme is "http" or "https";
}

internal sealed class OidcOptionsValidator(IOptions<AuthOptions> auth) : IValidateOptions<OidcOptions>
{
    public ValidateOptionsResult Validate(string? name, OidcOptions o)
    {
        if (auth.Value.Mode == AuthMode.Local) return ValidateOptionsResult.Success;
        var errors = new List<string>();
        if (!OidcValidation.Absolute(o.Authority) || !OidcValidation.Absolute(o.MetadataAddress) || !OidcValidation.Absolute(o.RedirectUri))
            errors.Add("Oidc:Authority, Oidc:MetadataAddress y Oidc:RedirectUri deben ser URL absolutas http(s).");
        if (string.IsNullOrWhiteSpace(o.ClientId) || string.IsNullOrWhiteSpace(o.ClientSecret))
            errors.Add("Oidc:ClientId y Oidc:ClientSecret son obligatorios con Auth:Mode distinto de local.");
        if (o.ReconcileMinutes <= 0 || o.OrphanGraceHours < 0 || o.MaxMissingRatio is <= 0 or > 1 || o.MinMissingAbsolute < 0)
            errors.Add("Oidc:ReconcileMinutes, OrphanGraceHours, MaxMissingRatio y MinMissingAbsolute no son válidos.");
        return errors.Count == 0 ? ValidateOptionsResult.Success : ValidateOptionsResult.Fail(errors);
    }
}

internal sealed class IdpAdminOptionsValidator(IOptions<AuthOptions> auth) : IValidateOptions<IdpAdminOptions>
{
    public ValidateOptionsResult Validate(string? name, IdpAdminOptions o)
    {
        if (auth.Value.Mode == AuthMode.Local) return ValidateOptionsResult.Success;
        var errors = new List<string>();
        if (!OidcValidation.Absolute(o.BaseUrl) || string.IsNullOrWhiteSpace(o.Realm))
            errors.Add("IdpAdmin:BaseUrl debe ser una URL absoluta http(s) e IdpAdmin:Realm es obligatorio con Auth:Mode distinto de local.");
        if (string.IsNullOrWhiteSpace(o.ClientId) || string.IsNullOrWhiteSpace(o.ClientSecret))
            errors.Add("IdpAdmin:ClientId e IdpAdmin:ClientSecret son obligatorios con Auth:Mode distinto de local.");
        if (o.RequestTimeoutSeconds <= 0) errors.Add("IdpAdmin:RequestTimeoutSeconds debe ser positivo.");
        return errors.Count == 0 ? ValidateOptionsResult.Success : ValidateOptionsResult.Fail(errors);
    }
}
