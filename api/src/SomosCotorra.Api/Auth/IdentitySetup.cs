using Microsoft.AspNetCore.Identity;

namespace SomosCotorra.Api.Auth;

/// <summary>Opciones de Identity compartidas por la API y por el host de comandos (<c>idp-admin</c>): una sola política de contraseñas.</summary>
public static class IdentitySetup
{
    /// <summary>Longitud máxima de una contraseña (la misma que validan el registro y el cambio de contraseña).</summary>
    public const int MaxPasswordLength = 128;

    public static void Configure(IdentityOptions o)
    {
        o.User.RequireUniqueEmail = true;
        o.Password.RequiredLength = 10;
        o.Password.RequireDigit = true;
        o.Password.RequireLowercase = true;
        o.Password.RequireUppercase = true;
        o.Password.RequireNonAlphanumeric = true;
        o.Lockout.AllowedForNewUsers = true;
        o.Lockout.MaxFailedAccessAttempts = 5;
        o.Lockout.DefaultLockoutTimeSpan = TimeSpan.FromMinutes(15);
    }
}
