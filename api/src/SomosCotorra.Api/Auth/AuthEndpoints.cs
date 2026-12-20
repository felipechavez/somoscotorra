using System.Data;
using System.Net.Mail;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;
using SomosCotorra.Api.Realtime;
using SomosCotorra.Api.Invites;
using SomosCotorra.Api.Servers;

namespace SomosCotorra.Api.Auth;

public sealed record RegisterRequest(string? Email, string? DisplayName, string? Password, string? InviteCode);
public sealed record LoginRequest(string? Email, string? Password);
public sealed record UserResponse(Guid Id, string DisplayName, string Email, Guid? AvatarId);
public sealed record AuthResponse(string AccessToken, int ExpiresIn, UserResponse User);

public static class AuthEndpoints
{
    public const string CookieName = "somoscotorra_refresh";
    public const string CookiePath = "/api/auth";

    // Clave del advisory lock que serializa los registros (arranque de la comunidad).
    internal const long RegistrationLockKey = 7_001_001;

    /// <summary>Mensaje de la política de contraseñas nuevas (el registro local y el alta cerrada de OIDC dan el mismo).</summary>
    internal const string PasswordPolicyMessage =
        "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).";

    // Hash ficticio para igualar el coste de login con un correo inexistente.
    private static readonly string DummyHash = new PasswordHasher<User>().HashPassword(new User(), Guid.NewGuid().ToString("N"));

    public static void Map(IEndpointRouteBuilder app)
    {
        var auth = app.MapGroup("/api/auth").AllowAnonymous().RequireRateLimiting("auth");
        // Solo revela el modo y la web lo pide en cada carga: no gasta la cuota de «auth» (login, refresh y OIDC). Lo cubre el límite global del gateway.
        auth.MapGet("/options", Options).DisableRateLimiting();
        // Contraseña propia: en modo oidc no existen (la contraseña vive en Keycloak).
        auth.MapPost("/register", Register).RequireAuthMode(AuthMode.Local, AuthMode.Dual);
        auth.MapPost("/login", Login).RequireAuthMode(AuthMode.Local, AuthMode.Dual);
        auth.MapPost("/refresh", Refresh);
        auth.MapPost("/logout", Logout);

        app.MapGet("/api/me", Me).RequireAuthorization();
    }

    private static IResult Options(IOptions<AuthOptions> options) =>
        Results.Ok(new { mode = options.Value.Mode.ToString().ToLowerInvariant() });

    private static IResult InvalidCredentials() =>
        ApiResults.Unauthorized("Credenciales no válidas", "Correo o contraseña incorrectos.");

    private static async Task<IResult> Register(
        RegisterRequest request, SomosCotorraDbContext db, UserManager<User> users, TokenService tokens,
        TimeProvider time, HttpContext http, IOptions<AuthOptions> authOptions, RealtimeNotifier notifier, CancellationToken ct)
    {
        var errors = new ValidationErrors();
        var email = request.Email?.Trim() ?? string.Empty;
        if (email.Length is 0 or > 256 || !MailAddress.TryCreate(email, out var parsed) || parsed.Address != email)
            errors.Add("email", "El correo no es válido.");
        var displayName = errors.Name("displayName", request.DisplayName, 32);
        if (string.IsNullOrEmpty(request.Password) || request.Password.Length > 128)
            errors.Add("password", "La contraseña es obligatoria y debe tener como máximo 128 caracteres.");
        if (request.InviteCode is { Length: > 64 })
            errors.Add("inviteCode", "El código de invitación no es válido.");
        if (errors.Any) return errors.ToResult();

        var now = time.GetUtcNow();
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);

        // Serializa los registros: evita que dos peticiones simultáneas pasen por la excepción de arranque.
        await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock({RegistrationLockKey})", ct);
        var firstUser = !await db.Users.AnyAsync(ct);

        Guid? serverId = null;
        if (!string.IsNullOrWhiteSpace(request.InviteCode))
        {
            serverId = await InviteEndpoints.ConsumeAsync(db, request.InviteCode, now, ct);
        }
        if (serverId is null && !firstUser)
            return ApiResults.Forbidden("El registro está cerrado: se necesita una invitación válida.");

        var user = new User { Id = Guid.NewGuid(), UserName = email, Email = email, DisplayName = displayName, CreatedAt = now };
        var created = await users.CreateAsync(user, request.Password!);
        if (!created.Succeeded)
        {
            // La transacción se revierte al salir: la invitación no se consume.
            if (created.Errors.Any(e => e.Code is "DuplicateEmail" or "DuplicateUserName"))
                return ApiResults.Conflict("No se pudo completar el registro con esos datos.");
            errors.Add("password", PasswordPolicyMessage);
            return errors.ToResult();
        }

        if (serverId is not null)
        {
            db.Members.Add(new Member { ServerId = serverId.Value, UserId = user.Id, Role = ServerRole.Member, JoinedAt = now });
            await db.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        if (serverId is not null) await InviteEndpoints.AnnounceJoinAsync(db, notifier, serverId.Value, user.Id, now, ct);

        var response = await StartSessionAsync(user, tokens, http, authOptions.Value, ct);
        return Results.Created("/api/me", response);
    }

    private static async Task<IResult> Login(
        LoginRequest request, UserManager<User> users, TokenService tokens, HttpContext http,
        IOptions<AuthOptions> authOptions, ILogger<TokenService> logger, CancellationToken ct)
    {
        var errors = new ValidationErrors();
        if (string.IsNullOrWhiteSpace(request.Email) || request.Email.Length > 256)
            errors.Add("email", "El correo es obligatorio.");
        if (string.IsNullOrEmpty(request.Password) || request.Password.Length > 128)
            errors.Add("password", "La contraseña es obligatoria.");
        if (errors.Any) return errors.ToResult();

        var user = await users.FindByEmailAsync(request.Email!.Trim());
        if (user is null)
        {
            users.PasswordHasher.VerifyHashedPassword(new User(), DummyHash, request.Password!);
            return InvalidCredentials();
        }

        // Bloqueado y contraseña errónea dan la misma respuesta: no se revela el estado de la cuenta.
        // Una cuenta deshabilitada en Keycloak (RF-15) tampoco entra con la contraseña local: misma respuesta, sin revelar el estado.
        if (await users.IsLockedOutAsync(user) || user.IdpDisabledAt is not null) return InvalidCredentials();
        if (!await users.CheckPasswordAsync(user, request.Password!))
        {
            await users.AccessFailedAsync(user);
            logger.LogInformation("Login fallido del usuario {UserId}.", user.Id);
            return InvalidCredentials();
        }

        await users.ResetAccessFailedCountAsync(user);
        return Results.Ok(await StartSessionAsync(user, tokens, http, authOptions.Value, ct));
    }

    private static async Task<IResult> Refresh(
        TokenService tokens, HttpContext http, IOptions<AuthOptions> authOptions, CancellationToken ct)
    {
        var presented = http.Request.Cookies[CookieName];
        var rotation = string.IsNullOrEmpty(presented) ? null : await tokens.RotateAsync(presented, ct);
        if (rotation is null)
        {
            DeleteRefreshCookie(http, authOptions.Value);
            return ApiResults.Unauthorized("Sesión no válida", "La sesión ha caducado o no es válida.");
        }

        SetRefreshCookie(http, rotation.Refresh, authOptions.Value);
        return Results.Ok(BuildResponse(rotation.User, tokens, rotation.ReauthenticatedAt));
    }

    private static async Task<IResult> Logout(
        TokenService tokens, HttpContext http, IOptions<AuthOptions> authOptions, IIdpAdminClient idp,
        ILogger<TokenService> logger, CancellationToken ct)
    {
        var presented = http.Request.Cookies[CookieName];
        var revoked = string.IsNullOrEmpty(presented) ? null : await tokens.RevokeByTokenAsync(presented, ct);
        DeleteRefreshCookie(http, authOptions.Value);

        // RF-10: además se cierra la sesión de Keycloak. Mejor esfuerzo: un fallo no impide el cierre local.
        if (revoked?.IdpSessionId is { } sid && authOptions.Value.Mode != AuthMode.Local)
        {
            try
            {
                await idp.LogoutSessionAsync(sid, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                logger.LogWarning("No se pudo cerrar la sesión de Keycloak del usuario {UserId} ({Kind}).", revoked.UserId, ex.GetType().Name);
            }
        }
        return Results.NoContent();
    }

    private static async Task<IResult> Me(System.Security.Claims.ClaimsPrincipal principal, SomosCotorraDbContext db, CancellationToken ct)
    {
        var id = principal.GetUserId();
        var me = await db.Users.AsNoTracking().Where(u => u.Id == id)
            .Select(u => new UserResponse(u.Id, u.DisplayName, u.Email!, u.AvatarId)).FirstOrDefaultAsync(ct);
        return me is null ? ApiResults.Unauthorized("Sesión no válida", "El usuario ya no existe.") : Results.Ok(me);
    }

    internal static async Task<AuthResponse> StartSessionAsync(
        User user, TokenService tokens, HttpContext http, AuthOptions options, CancellationToken ct, string? idpSessionId = null)
    {
        var refresh = await tokens.IssueRefreshTokenAsync(user.Id, Guid.NewGuid(), ct, idpSessionId);
        SetRefreshCookie(http, refresh, options);
        return BuildResponse(user, tokens);
    }

    internal static AuthResponse BuildResponse(User user, TokenService tokens, DateTimeOffset? reauthenticatedAt = null)
    {
        var (token, expiresIn) = tokens.CreateAccessToken(user, reauthenticatedAt);
        return new AuthResponse(token, expiresIn, ToResponse(user));
    }

    internal static UserResponse ToResponse(User user) =>
        new(user.Id, user.DisplayName, user.Email!, user.AvatarId);

    private static CookieOptions CookieOptionsFor(AuthOptions options) => new()
    {
        HttpOnly = true,
        SameSite = SameSiteMode.Strict,
        Secure = options.CookieSecure,
        Path = CookiePath,
    };

    private static void SetRefreshCookie(HttpContext http, IssuedRefreshToken refresh, AuthOptions options)
    {
        var cookie = CookieOptionsFor(options);
        cookie.Expires = refresh.ExpiresAt;
        http.Response.Cookies.Append(CookieName, refresh.Value, cookie);
    }

    internal static void DeleteRefreshCookie(HttpContext http, AuthOptions options) =>
        http.Response.Cookies.Delete(CookieName, CookieOptionsFor(options));
}
