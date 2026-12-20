using System.Data;
using System.Net.Mail;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;
using SomosCotorra.Api.Invites;
using SomosCotorra.Api.Realtime;

namespace SomosCotorra.Api.Auth.Oidc;

public sealed record OidcRegisterRequest(string? InviteCode, string? Email, string? DisplayName, string? Password);

/// <summary>
/// Registro cerrado (RF-29, decisión 18): con el registro del realm desactivado, las cuentas nuevas las crea la API en Keycloak
/// después de validar la invitación. Solo existe en modo <c>oidc</c>. La contraseña solo vive en memoria durante la petición:
/// nunca se registra ni va a una excepción o a una respuesta.
/// </summary>
public static class OidcRegisterEndpoint
{
    /// <summary>Respuesta única de los conflictos (correo ya en uso local o en Keycloak): no revela dónde está el duplicado.</summary>
    public const string ConflictMessage = "No se pudo completar el registro con esos datos.";

    public const string ClosedMessage = "El registro está cerrado: se necesita una invitación válida.";

    public static void Map(IEndpointRouteBuilder app) =>
        app.MapPost("/api/auth/oidc/register", Register).AllowAnonymous().RequireRateLimiting("auth").RequireAuthMode(AuthMode.Oidc);

    private static async Task<IResult> Register(
        OidcRegisterRequest request, SomosCotorraDbContext db, UserManager<User> users, IIdpAdminClient idp,
        RealtimeNotifier notifier, TimeProvider time, ILoggerFactory loggers, CancellationToken ct)
    {
        var logger = loggers.CreateLogger("SomosCotorra.Api.Auth.Oidc.Register");

        // 1. Validación sin llamadas externas. Nada de esto depende de qué cuentas existen.
        var errors = new ValidationErrors();
        var email = request.Email?.Trim() ?? string.Empty;
        if (email.Length is 0 or > 256 || !MailAddress.TryCreate(email, out var parsed) || parsed.Address != email
            || !KeycloakEmailRules.IsAcceptable(email))
            errors.Add("email", "El correo no es válido.");
        var displayName = errors.Name("displayName", request.DisplayName, 32);
        if (!await MeetsPasswordPolicyAsync(users, request.Password))
            errors.Add("password", AuthEndpoints.PasswordPolicyMessage);
        if (request.InviteCode is { Length: > 64 })
            errors.Add("inviteCode", "El código de invitación no es válido.");
        if (errors.Any) return errors.ToResult();
        var password = request.Password!;

        var now = time.GetUtcNow();
        string? idpUserId = null;
        var localUserId = Guid.NewGuid();
        Guid? serverId = null;
        await using (var tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct))
        {
            try
            {
                // 2. Bloqueo del registro, primer usuario e invitación. Sin invitación válida (y sin ser el primero) se rechaza ANTES
                //    de mirar el correo: así no se puede enumerar quién tiene cuenta ni pre-registrar un correo ajeno.
                await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock({AuthEndpoints.RegistrationLockKey})", ct);
                var firstUser = !await db.Users.AnyAsync(ct);
                if (!string.IsNullOrWhiteSpace(request.InviteCode))
                    serverId = await InviteEndpoints.ConsumeAsync(db, request.InviteCode, now, ct);
                if (serverId is null && !firstUser) return ApiResults.Forbidden(ClosedMessage);

                // 3. Correo ya en uso en la base local: la transacción se revierte y la invitación no se gasta.
                if (await users.FindByEmailAsync(email) is not null) return ApiResults.Conflict(ConflictMessage);

                // 4. Perfil local sin contraseña (la contraseña vive en Keycloak).
                var user = new User { Id = localUserId, UserName = email, Email = email, DisplayName = displayName, CreatedAt = now };
                var created = await users.CreateAsync(user);
                if (!created.Succeeded)
                    return created.Errors.Any(e => e.Code is "DuplicateEmail" or "DuplicateUserName")
                        ? ApiResults.Conflict(ConflictMessage)
                        : Unavailable();

                // 5. Usuario de Keycloak con la contraseña. Un fallo aquí revierte el perfil local.
                try
                {
                    idpUserId = await idp.CreateUserWithPasswordAsync(email, displayName, localUserId.ToString(), password, ct);
                }
                catch (IdpAdminException ex)
                {
                    return await FailedCreationAsync(ex, idp, localUserId, logger);
                }
                catch (Exception)
                {
                    // Cancelación de la petición u otro fallo sin respuesta de Keycloak: el usuario pudo crearse igualmente y aún no
                    // tenemos su id, así que se busca por el atributo y se borra antes de propagar el fallo.
                    await CompensateByAttributeAsync(idp, localUserId, logger);
                    throw;
                }

                // 6. Vínculo y miembro; commit. Si algo falla desde aquí, el usuario de Keycloak ya existe: se borra (mejor esfuerzo).
                var linked = await users.AddLoginAsync(user, new UserLoginInfo(LocalProfile.Provider, idpUserId, LocalProfile.Provider));
                if (!linked.Succeeded) throw new InvalidOperationException("No se pudo guardar el vínculo con Keycloak.");
                if (serverId is not null) await LocalProfile.AddMemberAsync(db, serverId.Value, localUserId, now, ct);
                await tx.CommitAsync(ct);
            }
            catch
            {
                if (idpUserId is not null) await CompensateAsync(idp, idpUserId, localUserId, logger);
                throw;
            }
        }

        // 7. Tras el commit: los demás miembros reciben MemberJoined. Un fallo del aviso no deshace el alta.
        if (serverId is not null)
        {
            try
            {
                await InviteEndpoints.AnnounceJoinAsync(db, notifier, serverId.Value, localUserId, now, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning("No se pudo anunciar el ingreso del usuario {UserId} ({Kind}).", localUserId, ex.GetType().Name);
            }
        }
        logger.LogInformation("Cuenta creada para el usuario {UserId} con invitación: {WithInvite}.", localUserId, serverId is not null);
        return Results.Created("/api/auth/oidc/start", new { });
    }

    /// <summary>La política local de contraseñas (la misma que el registro local y que el realm). Sin llamadas externas.</summary>
    private static async Task<bool> MeetsPasswordPolicyAsync(UserManager<User> users, string? password)
    {
        if (string.IsNullOrEmpty(password) || password.Length > 128) return false;
        var probe = new User();
        foreach (var validator in users.PasswordValidators)
            if (!(await validator.ValidateAsync(users, probe, password)).Succeeded) return false;
        return true;
    }

    /// <summary>Traduce el fallo de la Admin API al alta: 409 y 400 con respuestas fijas, y 503 en el resto (con limpieza si hay duda).</summary>
    private static async Task<IResult> FailedCreationAsync(IdpAdminException ex, IIdpAdminClient idp, Guid localUserId, ILogger logger)
    {
        switch (ex.Status)
        {
            case 409:
                return ApiResults.Conflict(ConflictMessage);
            case 400 when ex.Field == "password":
                return Validation("password", AuthEndpoints.PasswordPolicyMessage);
            case 400 when ex.Field == "email":
                return Validation("email", "El correo no es válido.");
        }

        logger.LogWarning("Keycloak no creó la cuenta del usuario {UserId} ({Status}).", localUserId, ex.Status?.ToString() ?? "sin respuesta");
        // Sin respuesta o con un 5xx el usuario pudo crearse igualmente: se busca por el atributo y se borra.
        if (ex.Status is null or >= 500) await CompensateByAttributeAsync(idp, localUserId, logger);
        return Unavailable();
    }

    private static IResult Unavailable() =>
        Results.Problem(
            statusCode: StatusCodes.Status503ServiceUnavailable, title: "Servicio no disponible",
            detail: "No se pudo crear la cuenta ahora. Inténtalo de nuevo en unos minutos.");

    private static IResult Validation(string field, string message)
    {
        var errors = new ValidationErrors();
        errors.Add(field, message);
        return errors.ToResult();
    }

    private static async Task CompensateAsync(IIdpAdminClient idp, string idpUserId, Guid localUserId, ILogger logger)
    {
        try
        {
            // No depende de la petición HTTP (puede haberse cancelado): el borrado tiene su propio tope de tiempo.
            await idp.DeleteUserAsync(idpUserId, CancellationToken.None);
        }
        catch (Exception ex)
        {
            // Si tampoco se pudo borrar, la reconciliación (RF-15) lo verá como usuario huérfano de Keycloak.
            logger.LogWarning("No se pudo borrar de Keycloak la cuenta recién creada del usuario {UserId} ({Kind}).", localUserId, ex.GetType().Name);
        }
    }

    private static async Task CompensateByAttributeAsync(IIdpAdminClient idp, Guid localUserId, ILogger logger)
    {
        try
        {
            var orphan = await idp.FindByAttributeAsync("cotorra_user_id", localUserId.ToString(), CancellationToken.None);
            if (orphan is not null) await idp.DeleteUserAsync(orphan.Id, CancellationToken.None);
        }
        catch (Exception ex)
        {
            logger.LogWarning("No se pudo comprobar en Keycloak la cuenta del usuario {UserId} ({Kind}).", localUserId, ex.GetType().Name);
        }
    }
}
