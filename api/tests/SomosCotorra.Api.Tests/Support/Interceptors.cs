using System.Data.Common;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using SomosCotorra.Api.Realtime;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>Pausa UNA consulta que cumpla el filtro, después de ejecutarla (con datos ya posiblemente viejos), hasta <see cref="Release"/>.</summary>
public sealed class PauseInterceptor(Func<string, bool> match) : DbCommandInterceptor
{
    private volatile bool _armed;
    public SemaphoreSlim Entered { get; } = new(0);
    public SemaphoreSlim Release { get; } = new(0);

    public void Arm() => _armed = true;

    public override async ValueTask<DbDataReader> ReaderExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken ct = default)
    {
        if (_armed && match(command.CommandText))
        {
            _armed = false;
            Entered.Release();
            await Release.WaitAsync(ct);
        }
        return result;
    }
}

/// <summary>
/// Detiene las consultas que cumplan el filtro, justo después de ejecutarlas, hasta que lleguen <c>participants</c> (todas a la
/// vez). Hace determinista una carrera: todos han leído antes de que ninguno escriba. Si no llegan a tiempo, la consulta falla
/// y con ella la prueba (nunca se queda colgada).
/// </summary>
public sealed class ArrivalBarrierInterceptor(Func<string, bool> match) : DbCommandInterceptor
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(15);
    private volatile TaskCompletionSource? _all;
    private int _remaining;

    public void Arm(int participants)
    {
        Volatile.Write(ref _remaining, participants);
        _all = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    public void Disarm() => _all = null;

    public override async ValueTask<DbDataReader> ReaderExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken ct = default)
    {
        var all = _all;
        if (all is not null && match(command.CommandText))
        {
            if (Interlocked.Decrement(ref _remaining) == 0) all.TrySetResult();
            await all.Task.WaitAsync(Timeout, ct);
        }
        return result;
    }
}

public sealed class HubFaults
{
    public volatile bool FailAdds;
    public volatile bool FailRemovals;
}

/// <summary>IHubContext del hub con altas y bajas de grupo que fallan a demanda (simula Redis caído).</summary>
public sealed class FlakyHubContext(IHubContext<ChatHub> inner, HubFaults faults) : IHubContext<ChatHub>
{
    public IHubClients Clients => inner.Clients;
    public IGroupManager Groups { get; } = new FlakyGroups(inner.Groups, faults);

    public static void Install(IServiceCollection services, HubFaults faults) =>
        services.AddSingleton<IHubContext<ChatHub>>(sp =>
        {
            var real = typeof(IHubContext<>).Assembly.GetTypes().Single(t => t.Name == "HubContext`1").MakeGenericType(typeof(ChatHub));
            return new FlakyHubContext((IHubContext<ChatHub>)ActivatorUtilities.CreateInstance(sp, real), faults);
        });

    private sealed class FlakyGroups(IGroupManager inner, HubFaults faults) : IGroupManager
    {
        public Task AddToGroupAsync(string connectionId, string groupName, CancellationToken ct = default) =>
            faults.FailAdds ? throw new InvalidOperationException("fallo simulado") : inner.AddToGroupAsync(connectionId, groupName, ct);

        public Task RemoveFromGroupAsync(string connectionId, string groupName, CancellationToken ct = default) =>
            faults.FailRemovals ? throw new InvalidOperationException("fallo simulado") : inner.RemoveFromGroupAsync(connectionId, groupName, ct);
    }
}
