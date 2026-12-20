using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using SomosCotorra.Api.Auth;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>
/// Hace fallar con un conflicto de concurrencia el guardado de cualquier <see cref="User"/> modificado mientras está armado
/// (Identity lo convierte en un <c>IdentityResult</c> fallido, como al rotar el stamp en una carrera real).
/// </summary>
public sealed class UserUpdateFault : SaveChangesInterceptor
{
    public volatile bool Armed;

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        if (Armed && eventData.Context!.ChangeTracker.Entries<User>().Any(e => e.State == EntityState.Modified))
            throw new DbUpdateConcurrencyException("fallo simulado");
        return ValueTask.FromResult(result);
    }
}

/// <summary>Hace fallar con un error de base de datos el guardado de cualquier vínculo con un proveedor externo mientras está armado.</summary>
public sealed class LinkFault : SaveChangesInterceptor
{
    public volatile bool Armed;

    /// <summary>Con <see cref="Armed"/>, el fallo es una cancelación en lugar de un error de base de datos.</summary>
    public volatile bool Cancel;

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        if (Armed && eventData.Context!.ChangeTracker.Entries<Microsoft.AspNetCore.Identity.IdentityUserLogin<Guid>>().Any(e => e.State == EntityState.Added))
            throw Cancel ? new OperationCanceledException() : new DbUpdateException("fallo simulado");
        return ValueTask.FromResult(result);
    }
}
