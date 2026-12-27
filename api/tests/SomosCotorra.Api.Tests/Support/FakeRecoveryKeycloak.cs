using System.Net;
using System.Text;
using System.Text.Json.Nodes;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>
/// Doble HTTP de la parte de la Admin API que usa <c>idp-admin recovery</c>: guarda el realm y los flujos en memoria y
/// reproduce lo que importa de Keycloak (un paso nace DISABLED, una actualización sin prioridad la deja en 0, el PUT del
/// realm lo sustituye entero, un flujo asignado no se puede borrar y un alias repetido da 409). No necesita Docker.
/// </summary>
public sealed class FakeRecoveryKeycloak : HttpMessageHandler
{
    public const string BuiltInFlow = "reset credentials";

    public sealed record Seen(HttpMethod Method, string Path, string Body, string? Bearer);

    public sealed class Flow
    {
        public required string Id { get; init; }
        public required string Alias { get; init; }
        public List<Entry> Entries { get; } = [];
    }

    public sealed class Entry
    {
        public required string Id { get; init; }
        public string? Provider { get; init; }
        public Flow? Sub { get; init; }
        public string Requirement { get; set; } = "DISABLED";
        public int Priority { get; set; }
        public string? ConfigId { get; set; }
    }

    private int _ids;
    private int _tokens;

    public List<Seen> Requests { get; } = [];
    public Dictionary<string, Flow> Flows { get; } = new();
    public Dictionary<string, JsonObject> Configs { get; } = new();

    public JsonObject Realm { get; set; } = new()
    {
        ["realm"] = "cotorra",
        ["resetPasswordAllowed"] = false,
        ["resetCredentialsFlow"] = BuiltInFlow,
        ["accessCodeLifespanLogin"] = 1800,
        ["accessCodeLifespanUserAction"] = 300,
        ["bruteForceProtected"] = true,
        ["smtpServer"] = new JsonObject(),
        ["attributes"] = new JsonObject { ["cotorra.prueba"] = "se conserva" },
    };

    /// <summary>Si devuelve una respuesta, la petición no llega a cambiar nada.</summary>
    public Func<Seen, Task<HttpResponseMessage?>>? Intercept { get; set; }

    public FakeRecoveryKeycloak() => Flows[BuiltInFlow] = new Flow { Id = "builtin", Alias = BuiltInFlow };

    public List<Seen> Admin => [.. Requests.Where(r => r.Path.StartsWith("/idp/admin/", StringComparison.Ordinal))];
    public List<Seen> Writes => [.. Admin.Where(r => r.Method != HttpMethod.Get)];
    public List<Seen> Tokens => [.. Requests.Where(r => r.Path.EndsWith("/token", StringComparison.Ordinal))];
    public bool Enabled => Realm["resetPasswordAllowed"]!.GetValue<bool>();
    public string Bound => Realm["resetCredentialsFlow"]!.GetValue<string>();

    public static HttpResponseMessage Status(HttpStatusCode status, string body = "") =>
        new(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        var body = request.Content is null ? "" : await request.Content.ReadAsStringAsync(ct);
        var seen = new Seen(request.Method, request.RequestUri!.AbsolutePath, body, request.Headers.Authorization?.Parameter);
        Requests.Add(seen);
        if (Intercept is not null && await Intercept(seen).WaitAsync(ct) is { } forced) return forced;
        if (seen.Path == "/idp/realms/master/protocol/openid-connect/token")
            return Status(HttpStatusCode.OK, $"{{\"access_token\":\"token-{++_tokens}\",\"expires_in\":60}}");

        const string prefix = "/idp/admin/realms/cotorra";
        if (!seen.Path.StartsWith(prefix, StringComparison.Ordinal)) return Status(HttpStatusCode.NotFound);
        var parts = seen.Path[prefix.Length..].Split('/', StringSplitOptions.RemoveEmptyEntries).Select(Uri.UnescapeDataString).ToArray();
        var json = body.Length > 0 ? JsonNode.Parse(body)!.AsObject() : null;
        var method = request.Method.Method;

        switch (method, parts)
        {
            case ("GET", []):
                return Ok(Realm);
            case ("PUT", []):
                Realm = json!;
                return Status(HttpStatusCode.NoContent);
            case ("GET", ["authentication", "flows"]):
                return Ok(new JsonArray([.. Flows.Values.Select(f => (JsonNode)new JsonObject { ["id"] = f.Id, ["alias"] = f.Alias })]));
            case ("POST", ["authentication", "flows"]):
                return Exists(json!["alias"]!.GetValue<string>()) ? Status(HttpStatusCode.Conflict) : Add(json["alias"]!.GetValue<string>());
            case ("DELETE", ["authentication", "flows", var id]):
                var doomed = Flows.Values.SingleOrDefault(f => f.Id == id);
                if (doomed is null) return Status(HttpStatusCode.NotFound);
                if (doomed.Alias == Bound) return Status(HttpStatusCode.BadRequest);
                Flows.Remove(doomed.Alias);
                return Status(HttpStatusCode.NoContent);
            case ("GET", ["authentication", "flows", var alias, "executions"]):
                return Find(alias) is { } flow ? Ok(Listing(flow)) : Status(HttpStatusCode.NotFound);
            case ("PUT", ["authentication", "flows", var alias, "executions"]):
                var target = All(Find(alias)!).Single(e => e.Id == json!["id"]!.GetValue<string>());
                target.Requirement = json!["requirement"]!.GetValue<string>();
                target.Priority = json["priority"]?.GetValue<int>() ?? 0;
                return Status(HttpStatusCode.NoContent);
            case ("POST", ["authentication", "flows", var alias, "executions", "execution"]):
                AddEntry(Find(alias)!, json!["provider"]!.GetValue<string>(), null);
                return Status(HttpStatusCode.Created);
            case ("POST", ["authentication", "flows", var alias, "executions", "flow"]):
                var name = json!["alias"]!.GetValue<string>();
                if (Exists(name)) return Status(HttpStatusCode.Conflict);
                AddEntry(Find(alias)!, null, new Flow { Id = $"f{++_ids}", Alias = name });
                return Status(HttpStatusCode.Created);
            case ("POST", ["authentication", "executions", var execution, "config"]):
                var entry = Flows.Values.SelectMany(All).Single(e => e.Id == execution);
                entry.ConfigId = $"c{++_ids}";
                Configs[entry.ConfigId] = json!;
                return Status(HttpStatusCode.Created);
            case ("GET", ["authentication", "config", var config]):
                return Configs.TryGetValue(config, out var stored) ? Ok(stored) : Status(HttpStatusCode.NotFound);
            default:
                return Status(HttpStatusCode.NotFound);
        }
    }

    private static HttpResponseMessage Ok(JsonNode node) => Status(HttpStatusCode.OK, node.ToJsonString());

    private HttpResponseMessage Add(string alias)
    {
        Flows[alias] = new Flow { Id = $"f{++_ids}", Alias = alias };
        return Status(HttpStatusCode.Created);
    }

    private void AddEntry(Flow flow, string? provider, Flow? sub) => flow.Entries.Add(new Entry
    {
        Id = $"e{++_ids}", Provider = provider, Sub = sub, Priority = flow.Entries.Count == 0 ? 0 : flow.Entries.Max(e => e.Priority) + 1,
    });

    public bool Exists(string alias) => Find(alias) is not null;

    public Flow? Find(string alias) =>
        Flows.GetValueOrDefault(alias) ?? Flows.Values.SelectMany(All).Select(e => e.Sub).FirstOrDefault(s => s?.Alias == alias);

    public static IEnumerable<Entry> All(Flow flow) =>
        flow.Entries.SelectMany(e => e.Sub is null ? [e] : new[] { e }.Concat(All(e.Sub)));

    /// <summary>Añade un flujo propio de un solo nivel, como uno creado a mano.</summary>
    public void CreateForeignFlow(string alias) => Add(alias);

    /// <summary>Los pasos como los lista Keycloak: aplanados, por prioridad dentro de cada nivel.</summary>
    public JsonArray Listing(Flow flow)
    {
        var list = new JsonArray();
        void Walk(Flow current, int level)
        {
            foreach (var e in current.Entries.OrderBy(e => e.Priority))
            {
                var node = new JsonObject
                {
                    ["id"] = e.Id, ["level"] = level, ["requirement"] = e.Requirement, ["priority"] = e.Priority,
                    ["displayName"] = e.Sub?.Alias ?? e.Provider,
                };
                if (e.Provider is not null) node["providerId"] = e.Provider;
                if (e.ConfigId is not null) node["authenticationConfig"] = e.ConfigId;
                list.Add(node);
                if (e.Sub is not null) Walk(e.Sub, level + 1);
            }
        }
        Walk(flow, 0);
        return list;
    }
}
