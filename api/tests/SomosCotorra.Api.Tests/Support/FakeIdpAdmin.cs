using System.Collections.Concurrent;
using SomosCotorra.Api.Auth.Idp;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>
/// Doble de la Admin API de Keycloak: guarda las llamadas, mantiene usuarios, sesiones y credenciales en memoria y puede fallar
/// a demanda (toda llamada con <see cref="FailWith"/> o solo una operación con <see cref="FailOps"/>).
/// </summary>
public sealed class FakeIdpAdmin : IIdpAdminClient
{
    public sealed record Call(string Op, string? Id = null, string? Detail = null);

    private readonly ConcurrentQueue<Call> _calls = new();

    /// <summary>Si no es null, toda llamada lanza esta excepción (Keycloak caído).</summary>
    public volatile Exception? FailWith;

    /// <summary>Fallo solo de una operación (por su nombre, p. ej. «DeleteUser»).</summary>
    public ConcurrentDictionary<string, Exception> FailOps { get; } = new();

    /// <summary>Fallos pendientes de una operación: cada llamada consume uno y falla con la excepción indicada (fallos sueltos).</summary>
    public ConcurrentDictionary<string, (int Remaining, Exception Failure)> FailOpOnce { get; } = new();

    /// <summary>Usuarios de Keycloak que devuelve <see cref="ListUsersAsync"/>, por id.</summary>
    public ConcurrentDictionary<string, IdpUser> Users { get; } = new();

    /// <summary>Sesiones de SSO por usuario de Keycloak.</summary>
    public ConcurrentDictionary<string, List<IdpSession>> Sessions { get; } = new();

    /// <summary>Credenciales por usuario de Keycloak.</summary>
    public ConcurrentDictionary<string, List<IdpCredential>> Credentials { get; } = new();

    /// <summary>Usuarios que existen pero que <see cref="ListUsersAsync"/> no devuelve (paginación inestable).</summary>
    public ConcurrentDictionary<string, byte> HiddenFromList { get; } = new();

    /// <summary>Usuarios que el doble tiene por <c>cotorra_user_id</c> (lo que devuelve <see cref="FindByAttributeAsync"/>); id local → id de Keycloak.</summary>
    public ConcurrentDictionary<string, string> ByLocalId { get; } = new();

    /// <summary>Usuarios que el doble tiene por correo (en minúsculas, como Keycloak) → id de Keycloak. Lo usa <see cref="FindByEmailAsync"/>.</summary>
    public ConcurrentDictionary<string, string> ByEmail { get; } = new();

    /// <summary>Correos que <see cref="CreateMigratedUserAsync"/> rechaza con un 400, como haría Keycloak.</summary>
    public ConcurrentDictionary<string, byte> RejectedEmails { get; } = new();

    /// <summary>Contraseñas importadas (migración y sincronización) por usuario de Keycloak.</summary>
    public ConcurrentDictionary<string, IdpImportedPassword> ImportedPasswords { get; } = new();

    /// <summary>Contraseñas en claro con las que se crearon usuarios (<see cref="CreateUserWithPasswordAsync"/>), por usuario de Keycloak.</summary>
    public ConcurrentDictionary<string, string> CreatedPasswords { get; } = new();

    /// <summary>Si es true, <see cref="CreateUserWithPasswordAsync"/> rechaza la contraseña con un 400 de política, como haría Keycloak.</summary>
    public volatile bool RejectPasswords;

    /// <summary>Si es true, <see cref="CreateUserWithPasswordAsync"/> crea el usuario pero falla sin respuesta (tiempo agotado): la API no sabe si se creó.</summary>
    public volatile bool LoseCreateResponse;

    /// <summary>Si es true, <see cref="CreateUserWithPasswordAsync"/> crea el usuario y después lanza <see cref="OperationCanceledException"/> (la petición se cancela mientras Keycloak procesa el alta).</summary>
    public volatile bool CancelAfterCreate;

    /// <summary>Retraso de <see cref="CreateUserWithPasswordAsync"/> para provocar solapes entre registros simultáneos.</summary>
    public volatile int CreateDelayMs;

    /// <summary>Retraso de <see cref="CreateUserWithPasswordAsync"/> DESPUÉS de crear el usuario (con el token de la petición): permite cancelar la petición cuando el usuario ya existe en Keycloak pero la API aún no tiene su id.</summary>
    public volatile int CreateDelayAfterMs;

    /// <summary>Retraso de <see cref="DeleteUserAsync"/> para provocar solapes.</summary>
    public volatile int DeleteDelayMs;

    public IReadOnlyList<Call> Calls => [.. _calls];

    public int Count(string op, string? id = null) => _calls.Count(c => c.Op == op && (id is null || c.Id == id));

    /// <summary>Vuelve al estado inicial entre pruebas que comparten la API.</summary>
    public void Reset()
    {
        _calls.Clear();
        FailWith = null;
        FailOps.Clear();
        FailOpOnce.Clear();
        Users.Clear();
        Sessions.Clear();
        Credentials.Clear();
        HiddenFromList.Clear();
        ByLocalId.Clear();
        ByEmail.Clear();
        RejectedEmails.Clear();
        ImportedPasswords.Clear();
        CreatedPasswords.Clear();
        RejectPasswords = false;
        LoseCreateResponse = false;
        CancelAfterCreate = false;
        CreateDelayMs = 0;
        CreateDelayAfterMs = 0;
        DeleteDelayMs = 0;
    }

    private Task Record(string op, string? id = null, string? detail = null)
    {
        _calls.Enqueue(new Call(op, id, detail));
        if (FailWith is { } failure) return Task.FromException(failure);
        if (FailOpOnce.TryGetValue(op, out var once) && once.Remaining > 0)
        {
            FailOpOnce[op] = (once.Remaining - 1, once.Failure);
            return Task.FromException(once.Failure);
        }
        return FailOps.TryGetValue(op, out var opFailure) ? Task.FromException(opFailure) : Task.CompletedTask;
    }

    public async Task<string> CreateUserAsync(string email, string displayName, string localUserId, CancellationToken ct)
    {
        await Record("CreateUser", localUserId);
        return Guid.NewGuid().ToString();
    }

    public async Task<string> CreateUserWithPasswordAsync(
        string email, string displayName, string localUserId, string password, CancellationToken ct)
    {
        await Record("CreateUserWithPassword", localUserId);
        if (CreateDelayMs > 0) await Task.Delay(CreateDelayMs, ct);
        var key = email.ToLowerInvariant();
        if (RejectedEmails.ContainsKey(key))
            throw new IdpAdminException("Keycloak respondió 400.", status: 400, field: "email", reason: "error-invalid-email");
        if (RejectPasswords)
            throw new IdpAdminException("Keycloak respondió 400.", status: 400, field: "password", reason: "password-policy");
        var id = Guid.NewGuid().ToString();
        if (!ByEmail.TryAdd(key, id)) throw new IdpAdminException("Keycloak respondió 409.", status: 409);
        Users[id] = new IdpUser(id, key, displayName, true, DateTimeOffset.UtcNow);
        ByLocalId[localUserId] = id;
        CreatedPasswords[id] = password;
        Credentials[id] = [new IdpCredential(Guid.NewGuid().ToString(), "password", null, DateTimeOffset.UtcNow)];
        if (CreateDelayAfterMs > 0) await Task.Delay(CreateDelayAfterMs, ct);
        if (CancelAfterCreate) throw new OperationCanceledException();
        if (LoseCreateResponse) throw new IdpAdminException("Keycloak no respondió a tiempo.");
        return id;
    }

    public async Task<string> CreateMigratedUserAsync(
        string email, string displayName, string localUserId, IdpImportedPassword? password, CancellationToken ct)
    {
        await Record("CreateMigratedUser", localUserId);
        var key = email.ToLowerInvariant();
        if (RejectedEmails.ContainsKey(key))
            throw new IdpAdminException("Keycloak respondió 400.", status: 400, field: "email", reason: "error-invalid-email");
        var id = Guid.NewGuid().ToString();
        if (!ByEmail.TryAdd(key, id)) throw new IdpAdminException("Keycloak respondió 409.", status: 409);
        Users[id] = new IdpUser(id, key, displayName, true, DateTimeOffset.UtcNow);
        ByLocalId[localUserId] = id;
        var credentials = new List<IdpCredential>();
        if (password is not null)
        {
            ImportedPasswords[id] = password;
            credentials.Add(new IdpCredential(Guid.NewGuid().ToString(), "password", null, DateTimeOffset.UtcNow));
        }
        Credentials[id] = credentials;
        return id;
    }

    public async Task SyncMigratedUserAsync(
        string idpUserId, string email, string displayName, string localUserId, IdpImportedPassword? password, CancellationToken ct)
    {
        await Record("SyncMigratedUser", idpUserId, localUserId);
        if (!Users.TryGetValue(idpUserId, out var user)) throw new IdpAdminException("Keycloak respondió 404.", status: 404);
        Users[idpUserId] = user with { Email = email.ToLowerInvariant(), DisplayName = displayName };
        if (password is not null) ImportedPasswords[idpUserId] = password;
    }

    public async Task<IdpUser?> FindByAttributeAsync(string name, string value, CancellationToken ct)
    {
        await Record("FindByAttribute", value);
        return name == "cotorra_user_id" && ByLocalId.TryGetValue(value, out var id) ? Users.GetValueOrDefault(id) : null;
    }

    public async Task<IdpUser?> GetUserAsync(string idpUserId, CancellationToken ct)
    {
        await Record("GetUser", idpUserId);
        return Users.GetValueOrDefault(idpUserId);
    }

    public async Task<IdpUser?> FindByEmailAsync(string email, CancellationToken ct)
    {
        await Record("FindByEmail");
        return ByEmail.TryGetValue(email.ToLowerInvariant(), out var id) ? Users.GetValueOrDefault(id) : null;
    }

    public Task UpdateUserAsync(string idpUserId, string? email, string? displayName, CancellationToken ct) =>
        Record("UpdateUser", idpUserId, email);

    public Task SetPasswordCredentialAsync(string idpUserId, string password, CancellationToken ct) =>
        Record("SetPassword", idpUserId);

    public async Task DeleteUserAsync(string idpUserId, CancellationToken ct)
    {
        await Record("DeleteUser", idpUserId);
        if (DeleteDelayMs > 0) await Task.Delay(DeleteDelayMs, ct);
        Users.TryRemove(idpUserId, out _);
        foreach (var (email, id) in ByEmail.ToArray()) if (id == idpUserId) ByEmail.TryRemove(email, out _);
        foreach (var (local, id) in ByLocalId.ToArray()) if (id == idpUserId) ByLocalId.TryRemove(local, out _);
    }

    public Task LogoutSessionAsync(string sessionId, CancellationToken ct) => Record("LogoutSession", sessionId);
    public Task LogoutUserAsync(string idpUserId, CancellationToken ct) => Record("LogoutUser", idpUserId);

    public async Task<IReadOnlyList<IdpSession>> ListUserSessionsAsync(string idpUserId, CancellationToken ct)
    {
        await Record("ListUserSessions", idpUserId);
        return Sessions.TryGetValue(idpUserId, out var sessions) ? [.. sessions] : [];
    }

    public async Task<IReadOnlyList<IdpUser>> ListUsersAsync(int first, int max, CancellationToken ct)
    {
        await Record("ListUsers", detail: $"{first}/{max}");
        return [.. Users.Values.Where(u => !HiddenFromList.ContainsKey(u.Id)).OrderBy(u => u.Id, StringComparer.Ordinal).Skip(first).Take(max)];
    }

    public async Task<IReadOnlyList<IdpCredential>> ListCredentialsAsync(string idpUserId, CancellationToken ct)
    {
        await Record("ListCredentials", idpUserId);
        return Credentials.TryGetValue(idpUserId, out var credentials) ? [.. credentials] : [];
    }

    public async Task DeleteCredentialAsync(string idpUserId, string credentialId, CancellationToken ct)
    {
        await Record("DeleteCredential", idpUserId, credentialId);
        if (Credentials.TryGetValue(idpUserId, out var credentials)) credentials.RemoveAll(c => c.Id == credentialId);
    }
}
