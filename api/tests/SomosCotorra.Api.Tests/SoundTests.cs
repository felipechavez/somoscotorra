using System.Net;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using SomosCotorra.Api.Attachments;
using SomosCotorra.Api.Realtime;
using SomosCotorra.Api.Sounds;
using SomosCotorra.Api.Tests.Support;
using TUnit.Assertions.Enums;

namespace SomosCotorra.Api.Tests;

/// <summary>Biblioteca de sonidos por servidor (plan 021, incremento 1): listar, añadir, borrar y descargar.</summary>
[ClassDataSource<ApiFactory>(Shared = SharedType.PerClass)]
[NotInParallel(nameof(SoundTests))]
[ParallelGroup(Tandas.T1)]
public class SoundTests(ApiFactory factory)
{
    private static readonly HttpClient S3 = new();

    // Como JSON.stringify en el navegador: sin escapar el «+» del base64 (que multiplicaría el tamaño del cuerpo).
    private static readonly JsonSerializerOptions Browser =
        new(JsonSerializerDefaults.Web) { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private sealed record UrlBody(string Url, DateTimeOffset ExpiresAt);

    private static string Sounds(World w) => $"{w.Base}/sounds";

    private static Task<HttpResponseMessage> PostRaw(Session session, string url, string json) =>
        session.Http.PostAsync(url, new StringContent(json, Encoding.UTF8, "application/json"));

    private static Task<HttpResponseMessage> Add(
        Session session, World w, byte[]? wav = null, string? name = "Aplauso", string? emoji = null) =>
        PostRaw(session, Sounds(w), JsonSerializer.Serialize(
            new { name, emoji, audio = Convert.ToBase64String(wav ?? TestSounds.Wav()) }, Browser));

    private static async Task<SoundResponse> AddOk(World w, byte[]? wav = null, string name = "Aplauso", string? emoji = null)
    {
        var response = await Add(w.Admin, w, wav, name, emoji);
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Created);
        return await response.ReadAsync<SoundResponse>();
    }

    private static async Task<SoundListResponse> ListAsync(Session session, World w)
    {
        var response = await session.Get(Sounds(w));
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        return await response.ReadAsync<SoundListResponse>();
    }

    private static Task<long?> SizeAsync(ApiFactory f, string key) =>
        f.Services.GetRequiredService<IObjectStorage>().GetSizeAsync(key, default);

    private static Task<int> QueuedAsync(ApiFactory f, string key) =>
        f.WithDbAsync(db => db.ObjectDeletions.CountAsync(d => d.ObjectKey == key));

    private static Task<int> RowsAsync(ApiFactory f, Guid serverId) =>
        f.WithDbAsync(db => db.ServerSounds.CountAsync(s => s.ServerId == serverId));

    private static Task<int> CleanupAsync(ApiFactory f) =>
        f.Services.GetServices<IHostedService>().OfType<AttachmentCleanupService>().Single().RunOnceAsync(default);

    private static async Task<HttpResponseMessage> DeleteServerAsync(World w) => await w.Owner.Delete(w.Base);

    private static async Task<ApiFactory> FactoryAsync(Action<ApiFactory> configure)
    {
        var f = new ApiFactory();
        configure(f);
        await f.InitializeAsync();
        return f;
    }

    // ---- Alta y lista ----

    [Test]
    public async Task Admin_y_propietario_anaden_y_el_objeto_queda_en_S3_con_los_mismos_bytes()
    {
        var w = await World.CreateAsync(factory);
        var empty = await ListAsync(w.Member, w);
        await Assert.That(empty.Sounds).IsEmpty();
        await Assert.That(empty.Max).IsEqualTo(24);

        var wav = TestSounds.Wav(48_000);
        var first = await AddOk(w, wav, "  Aplauso  ", "👏");
        var second = await (await Add(w.Owner, w, name: "Tambor")).ReadAsync<SoundResponse>();

        await Assert.That(first.Name).IsEqualTo("Aplauso");
        await Assert.That(first.Emoji).IsEqualTo("👏");
        await Assert.That(first.DurationMs).IsEqualTo(1000);
        await Assert.That(await SizeAsync(factory, ServerSound.Key(w.ServerId, first.Id))).IsEqualTo(wav.Length);
        var list = await ListAsync(w.Member, w);
        await Assert.That(list.Sounds.Select(s => s.Id)).IsEquivalentTo(new[] { first.Id, second.Id }, CollectionOrdering.Matching);

        // Solo los campos del contrato: ni clave, ni autor, ni fecha.
        using var json = JsonDocument.Parse(await (await w.Member.Get(Sounds(w))).Content.ReadAsStringAsync());
        var fields = json.RootElement.GetProperty("sounds")[0].EnumerateObject().Select(p => p.Name).ToList();
        await Assert.That(fields).IsEquivalentTo(new[] { "id", "name", "emoji", "durationMs" });
    }

    [Test]
    public async Task Nombre_emoji_y_audio_no_validos_dan_400_en_su_campo()
    {
        var w = await World.CreateAsync(factory);
        var audio = Convert.ToBase64String(TestSounds.Wav());

        async Task Rejects(object body, string field)
        {
            var response = await PostRaw(w.Admin, Sounds(w), JsonSerializer.Serialize(body, Browser));
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
            using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            await Assert.That(json.RootElement.GetProperty("errors").EnumerateObject().Select(p => p.Name))
                .IsEquivalentTo(new[] { field });
        }

        foreach (var name in new[] { null, "", "   ", "con\nsalto", "con\u0000nulo" })
            await Rejects(new { name, audio }, "name");
        foreach (var emoji in new[] { "", " ", "ab", "👏👏", "\u200B", "\u200D", "\u0301", "\t", "\uE000" })
            await Rejects(new { name = "Aplauso", emoji, audio }, "emoji");
        foreach (var bad in new string?[] { null, "", "no es base64 %%%", Convert.ToBase64String(new byte[200]), Convert.ToBase64String(TestSounds.Wav(channels: 2)) })
            await Rejects(new { name = "Aplauso", audio = bad }, "audio");

        await Assert.That(await RowsAsync(factory, w.ServerId)).IsEqualTo(0);
    }

    [Test]
    public async Task Limites_del_nombre_el_emoji_y_la_duracion()
    {
        var w = await World.CreateAsync(factory);
        await Assert.That((await Add(w.Admin, w, name: new string('a', 32))).StatusCode).IsEqualTo(HttpStatusCode.Created);
        await Assert.That((await Add(w.Admin, w, name: new string('a', 33))).StatusCode).IsEqualTo(HttpStatusCode.BadRequest);

        // Emoji compuesto (varios puntos de código unidos, un solo grafema), bandera, tecla y ausente.
        foreach (var emoji in new[] { "👨‍👩‍👧‍👦", "🇲🇽", "1️⃣" })
            await Assert.That((await AddOk(w, emoji: emoji)).Emoji).IsEqualTo(emoji);
        await Assert.That((await AddOk(w, emoji: null)).Emoji).IsNull();
        var withoutProperty = await PostRaw(w.Admin, Sounds(w),
            JsonSerializer.Serialize(new { name = "Sin emoji", audio = Convert.ToBase64String(TestSounds.Wav()) }, Browser));
        await Assert.That(withoutProperty.StatusCode).IsEqualTo(HttpStatusCode.Created);

        await Assert.That((await AddOk(w, TestSounds.Wav(TestSounds.FiveSeconds))).DurationMs).IsEqualTo(5000);
        var tooLong = await Add(w.Admin, w, TestSounds.Wav(TestSounds.FiveSeconds + 1));
        await Assert.That(tooLong.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
    }

    [Test]
    public async Task Con_24_sonidos_el_siguiente_da_409_y_al_borrar_uno_vuelve_a_haber_hueco()
    {
        FlakyStorage storage = null!;
        await using var f = await FactoryAsync(x => x.ConfigureTestServices = s => FlakyStorage.Install(s, created => storage = created));
        var w = await World.CreateAsync(f);
        var ids = new List<Guid>();
        for (var i = 0; i < 24; i++) ids.Add((await AddOk(w, name: $"Sonido {i}")).Id);

        await Assert.That((await Add(w.Admin, w)).StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        await Assert.That(await RowsAsync(f, w.ServerId)).IsEqualTo(24);
        // Ningún objeto nuevo en S3: toda escritura pasa por este almacenamiento y solo constan las 24 aceptadas.
        await Assert.That(storage.Written).IsEquivalentTo(ids.Select(id => ServerSound.Key(w.ServerId, id)));

        await Assert.That((await w.Admin.Delete($"{Sounds(w)}/{ids[0]}")).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That((await Add(w.Admin, w)).StatusCode).IsEqualTo(HttpStatusCode.Created);
    }

    [Test]
    public async Task Dos_altas_simultaneas_con_23_dan_201_y_409_sin_objetos_de_mas()
    {
        FlakyStorage storage = null!;
        var fault = new SoundSaveFault();
        await using var f = await FactoryAsync(x => x.ConfigureTestServices = services =>
        {
            FlakyStorage.Install(services, s => storage = s);
            services.AddSingleton<IInterceptor>(fault);
        });
        var w = await World.CreateAsync(f);
        for (var i = 0; i < 23; i++) await AddOk(w, name: $"Sonido {i}");
        storage.Written.Clear();
        // La retirada del objeto rechazado llega con la fila del servidor ya libre (NOWAIT falla si sigue bloqueada).
        var deletesWithoutLock = 0;
        storage.BeforeDelete = async () =>
        {
            await f.WithDbAsync(db => db.Database.ExecuteSqlAsync(
                $"SELECT \"Id\" FROM \"Servers\" WHERE \"Id\" = {w.ServerId} FOR UPDATE NOWAIT"));
            Interlocked.Increment(ref deletesWithoutLock);
        };

        // La primera se detiene con la fila insertada y sin confirmar; la segunda arranca entonces.
        fault.Pause = true;
        var first = Add(w.Admin, w);
        await Assert.That(await fault.Entered.WaitAsync(TimeSpan.FromSeconds(30))).IsTrue();
        var second = Add(w.Owner, w);
        await Task.WhenAny(second, WaitForLockWaitAsync(f)); // con el bloqueo, espera; sin él, termina por su cuenta
        fault.Release.Release();

        await Assert.That((await first).StatusCode).IsEqualTo(HttpStatusCode.Created);
        await Assert.That((await second).StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        await Assert.That(await RowsAsync(f, w.ServerId)).IsEqualTo(24);
        await Assert.That(storage.Written.Count).IsEqualTo(2);
        await Assert.That(deletesWithoutLock).IsEqualTo(1);
        var stored = 0;
        foreach (var key in storage.Written)
            if (await SizeAsync(f, key) is not null) stored++;
        await Assert.That(stored).IsEqualTo(1);
    }

    [Test]
    public async Task Un_fallo_de_S3_o_de_la_base_de_datos_no_deja_restos_ni_detalles_internos()
    {
        FlakyStorage storage = null!;
        var fault = new SoundSaveFault();
        await using var f = await FactoryAsync(x => x.ConfigureTestServices = services =>
        {
            FlakyStorage.Install(services, s => storage = s);
            services.AddSingleton<IInterceptor>(fault);
        });
        var w = await World.CreateAsync(f);
        await using var probe = await HubProbe.ConnectAsync(f, w.Member);
        _ = f.Services.GetRequiredService<IObjectStorage>();

        async Task Fails()
        {
            var response = await Add(w.Admin, w);
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.InternalServerError);
            await Assert.That(await response.Content.ReadAsStringAsync()).DoesNotContain("simulado");
            await Assert.That(await RowsAsync(f, w.ServerId)).IsEqualTo(0);
        }

        storage.FailPut = true;
        await Fails();
        storage.FailPut = false;

        fault.Fail = true;
        await Fails();
        fault.Fail = false;

        var key = storage.Written.Single();
        await Assert.That(await SizeAsync(f, key)).IsNull();
        await probe.AssertNoneAsync(ChatEvents.SoundsChanged);
    }

    [Test]
    public async Task Json_mal_formado_da_400_y_un_cuerpo_demasiado_grande_413()
    {
        var w = await World.CreateAsync(factory);
        foreach (var json in new[] { "{", "[]", "null", "{\"name\": 7}", "{\"name\":\"a\",\"emoji\":\"\\ud800\",\"audio\":\"\"}" })
        {
            var response = await PostRaw(w.Admin, Sounds(w), json);
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest).Because(json);
        }

        var huge = JsonSerializer.Serialize(new { name = "Aplauso", audio = new string('A', SoundEndpoints.MaxBodyBytes) });
        await Assert.That((await PostRaw(w.Admin, Sounds(w), huge)).StatusCode).IsEqualTo(HttpStatusCode.RequestEntityTooLarge);
        await Assert.That(await RowsAsync(factory, w.ServerId)).IsEqualTo(0);
    }

    [Test]
    public async Task Sin_sesion_ajeno_y_miembro_sin_rol_no_pueden_cambiar_nada()
    {
        var w = await World.CreateAsync(factory);
        var sound = await AddOk(w);
        var one = $"{Sounds(w)}/{sound.Id}";
        var anonymous = factory.CreateAnonymous();

        await Assert.That((await anonymous.GetAsync(Sounds(w))).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That((await anonymous.PostAsync(Sounds(w), new StringContent("{}", Encoding.UTF8, "application/json"))).StatusCode)
            .IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That((await anonymous.DeleteAsync(one)).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That((await anonymous.GetAsync($"{one}/audio")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);

        await Assert.That((await w.Outsider.Get(Sounds(w))).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That((await Add(w.Outsider, w)).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That((await w.Outsider.Delete(one)).StatusCode).IsEqualTo(HttpStatusCode.NotFound);

        await Assert.That((await w.Member.Get(Sounds(w))).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That((await Add(w.Member, w)).StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
        await Assert.That((await w.Member.Delete(one)).StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
        await Assert.That(await RowsAsync(factory, w.ServerId)).IsEqualTo(1);
    }

    [Test]
    public async Task Anadir_y_borrar_emiten_SoundsChanged_a_los_miembros_y_no_a_los_ajenos_ni_registran_el_nombre()
    {
        var w = await World.CreateAsync(factory);
        await using var member = await HubProbe.ConnectAsync(factory, w.Member);
        await using var stranger = await HubProbe.ConnectAsync(factory, w.Outsider);
        bool Mine(JsonElement p) => p.GetProperty("serverId").GetGuid() == w.ServerId;
        const string secretName = "Nombre-que-no-debe-registrarse";

        var sound = await AddOk(w, name: secretName);
        await member.WaitForAsync(ChatEvents.SoundsChanged, Mine);
        await w.Member.Get($"{Sounds(w)}/{sound.Id}/audio");
        await Assert.That((await w.Admin.Delete($"{Sounds(w)}/{sound.Id}")).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await CleanupAsync(factory);

        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (member.Count(ChatEvents.SoundsChanged, Mine) < 2 && DateTime.UtcNow < deadline) await Task.Delay(25);
        await Assert.That(member.Count(ChatEvents.SoundsChanged, Mine)).IsEqualTo(2);
        await stranger.AssertNoneAsync(ChatEvents.SoundsChanged, Mine);
        await Assert.That(factory.Logs).DoesNotContain(l => l.Contains(secretName) || l.Contains("X-Amz-Signature"));
    }

    [Test]
    public async Task La_subida_once_en_la_ventana_da_429_y_la_lista_no_tiene_ese_limite()
    {
        await using var limited = await FactoryAsync(x => x.Settings["RateLimiting:Enabled"] = "true");
        var w = await World.CreateAsync(limited);

        for (var i = 0; i < 10; i++)
            await Assert.That((await Add(w.Admin, w)).StatusCode).IsEqualTo(HttpStatusCode.Created);
        await Assert.That((await Add(w.Admin, w)).StatusCode).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That((await ListAsync(w.Admin, w)).Sounds.Count).IsEqualTo(10);
    }

    // ---- Borrado ----

    [Test]
    public async Task Borrar_quita_el_sonido_encola_su_clave_y_la_limpieza_borra_el_objeto_y_repetir_da_404()
    {
        var w = await World.CreateAsync(factory);
        var sound = await AddOk(w);
        var kept = await AddOk(w, name: "Otro");
        var key = ServerSound.Key(w.ServerId, sound.Id);

        await Assert.That((await w.Admin.Delete($"{Sounds(w)}/{sound.Id}")).StatusCode).IsEqualTo(HttpStatusCode.NoContent);

        await Assert.That((await ListAsync(w.Member, w)).Sounds.Select(s => s.Id)).IsEquivalentTo(new[] { kept.Id });
        await Assert.That(await QueuedAsync(factory, key)).IsEqualTo(1);
        await Assert.That((await w.Admin.Delete($"{Sounds(w)}/{sound.Id}")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await CleanupAsync(factory);
        await Assert.That(await SizeAsync(factory, key)).IsNull();
        await Assert.That(await SizeAsync(factory, ServerSound.Key(w.ServerId, kept.Id))).IsNotNull();
    }

    [Test]
    public async Task Un_sonido_de_otro_servidor_o_un_id_mal_formado_dan_404()
    {
        var w = await World.CreateAsync(factory);
        var other = await World.CreateAsync(factory);
        var foreign = await AddOk(other);

        // Admin de «w» intentando tocar, a través de su servidor, un sonido de otro.
        await Assert.That((await w.Admin.Delete($"{Sounds(w)}/{foreign.Id}")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That((await w.Admin.Get($"{Sounds(w)}/{foreign.Id}/audio")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That((await w.Admin.Delete($"{Sounds(w)}/no-es-un-id")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That((await w.Admin.Get($"{Sounds(w)}/no-es-un-id/audio")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(await RowsAsync(factory, other.ServerId)).IsEqualTo(1);
    }

    [Test]
    public async Task Con_S3_caido_la_clave_sigue_en_la_cola_y_se_reintenta()
    {
        FlakyStorage storage = null!;
        await using var f = await FactoryAsync(x => x.ConfigureTestServices = s => FlakyStorage.Install(s, created => storage = created));
        var w = await World.CreateAsync(f);
        var sound = await AddOk(w);
        var key = ServerSound.Key(w.ServerId, sound.Id);
        await w.Admin.Delete($"{Sounds(w)}/{sound.Id}");

        storage.FailDelete = true;
        await CleanupAsync(f);
        await Assert.That(await QueuedAsync(f, key)).IsEqualTo(1);
        await Assert.That(await SizeAsync(f, key)).IsNotNull();

        storage.FailDelete = false;
        await CleanupAsync(f);
        await Assert.That(await QueuedAsync(f, key)).IsEqualTo(0);
        await Assert.That(await SizeAsync(f, key)).IsNull();
    }

    [Test]
    public async Task Borrar_el_servidor_borra_las_filas_y_encola_los_objetos_de_sus_sonidos_y_adjuntos()
    {
        var w = await World.CreateAsync(factory);
        var keys = new List<string>
        {
            ServerSound.Key(w.ServerId, (await AddOk(w)).Id),
            ServerSound.Key(w.ServerId, (await AddOk(w, name: "Otro")).Id),
        };
        // Un adjunto a la vez que los sonidos: van a la misma cola.
        var attachment = await w.Member.Post($"{w.Base}/channels/{w.GeneralChannelId}/attachments",
            new { fileName = "nota.txt", contentType = "text/plain", size = 4 });
        await Assert.That(attachment.StatusCode).IsEqualTo(HttpStatusCode.Created);
        var attachmentKey = await factory.WithDbAsync(db => db.Attachments
            .Where(a => a.ChannelId == w.GeneralChannelId).Select(a => a.ObjectKey).SingleAsync());
        var survivor = await World.CreateAsync(factory);
        var survivorKey = ServerSound.Key(survivor.ServerId, (await AddOk(survivor)).Id);

        await Assert.That((await DeleteServerAsync(w)).StatusCode).IsEqualTo(HttpStatusCode.NoContent);

        await Assert.That(await RowsAsync(factory, w.ServerId)).IsEqualTo(0);
        foreach (var key in keys.Append(attachmentKey))
            await Assert.That(await QueuedAsync(factory, key)).IsEqualTo(1);
        await Assert.That(await QueuedAsync(factory, survivorKey)).IsEqualTo(0);
        await CleanupAsync(factory);
        foreach (var key in keys)
            await Assert.That(await SizeAsync(factory, key)).IsNull();
        await Assert.That(await SizeAsync(factory, survivorKey)).IsNotNull();
    }

    [Test]
    public async Task Una_subida_en_curso_al_borrar_el_servidor_no_deja_un_objeto_sin_encolar()
    {
        FlakyStorage storage = null!;
        var fault = new SoundSaveFault();
        await using var f = await FactoryAsync(x => x.ConfigureTestServices = services =>
        {
            FlakyStorage.Install(services, s => storage = s);
            services.AddSingleton<IInterceptor>(fault);
        });
        var w = await World.CreateAsync(f);

        // La subida se detiene con la fila insertada y sin confirmar.
        fault.Pause = true;
        var upload = Add(w.Admin, w);
        await Assert.That(await fault.Entered.WaitAsync(TimeSpan.FromSeconds(30))).IsTrue();
        var delete = DeleteServerAsync(w);
        await WaitForLockWaitAsync(f); // el borrado está esperando a la subida
        fault.Release.Release();

        await Assert.That((await upload).StatusCode).IsEqualTo(HttpStatusCode.Created);
        await Assert.That((await delete).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        var key = storage.Written.Single();
        await Assert.That(await QueuedAsync(f, key)).IsEqualTo(1);
        await CleanupAsync(f);
        await Assert.That(await SizeAsync(f, key)).IsNull();
    }

    [Test]
    public async Task Borrar_un_sonido_y_su_servidor_a_la_vez_no_se_interbloquea_y_la_clave_se_encola_una_vez()
    {
        var pause = new SoundDeletePause();
        await using var f = await FactoryAsync(x => x.ConfigureTestServices = s => s.AddSingleton<IInterceptor>(pause));
        var w = await World.CreateAsync(f);
        var sound = await AddOk(w);
        var key = ServerSound.Key(w.ServerId, sound.Id);

        // El borrado del sonido se detiene con su fila borrada y la clave sin encolar.
        pause.Pause = true;
        var deleteSound = w.Admin.Delete($"{Sounds(w)}/{sound.Id}");
        await Assert.That(await pause.Entered.WaitAsync(TimeSpan.FromSeconds(30))).IsTrue();
        var deleteServer = DeleteServerAsync(w);
        await WaitForLockWaitAsync(f);
        pause.Release.Release();

        var statuses = new[] { (await deleteSound).StatusCode, (await deleteServer).StatusCode };
        await Assert.That(statuses)
            .IsEquivalentTo(new[] { HttpStatusCode.NoContent, HttpStatusCode.NoContent }, CollectionOrdering.Matching);
        await Assert.That(await QueuedAsync(f, key)).IsEqualTo(1);
        await CleanupAsync(f);
        await Assert.That(await SizeAsync(f, key)).IsNull();
    }

    [Test]
    public async Task Si_el_servidor_se_borra_antes_de_guardar_la_subida_da_404_y_retira_el_objeto()
    {
        FlakyStorage storage = null!;
        await using var f = await FactoryAsync(x => x.ConfigureTestServices = s => FlakyStorage.Install(s, created => storage = created));
        var w = await World.CreateAsync(f);
        _ = f.Services.GetRequiredService<IObjectStorage>();
        using var written = new SemaphoreSlim(0);
        using var release = new SemaphoreSlim(0);
        storage.AfterPut = async () => { written.Release(); await release.WaitAsync(TimeSpan.FromSeconds(30)); };

        var upload = Add(w.Admin, w);
        await Assert.That(await written.WaitAsync(TimeSpan.FromSeconds(30))).IsTrue();
        await Assert.That((await DeleteServerAsync(w)).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        release.Release();

        await Assert.That((await upload).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(await SizeAsync(f, storage.Written.Single())).IsNull();
    }

    private static async Task WaitForLockWaitAsync(ApiFactory f)
    {
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (DateTime.UtcNow < deadline)
        {
            var waiting = await f.WithDbAsync(db => db.Database
                .SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")
                .SingleAsync());
            if (waiting > 0) return;
            await Task.Delay(50);
        }
        throw new TimeoutException("Ninguna consulta quedó esperando un bloqueo.");
    }

    // ---- Cuenta y descarga ----

    [Test]
    public async Task Borrar_la_cuenta_del_autor_conserva_el_sonido()
    {
        var w = await World.CreateAsync(factory);
        var sound = await AddOk(w);

        var response = await w.Admin.Post("/api/auth/delete-account", new { password = ApiFactory.TestPass, confirmation = "ELIMINAR" });
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NoContent);

        await Assert.That((await ListAsync(w.Member, w)).Sounds.Select(s => s.Id)).IsEquivalentTo(new[] { sound.Id });
        await Assert.That(await SizeAsync(factory, ServerSound.Key(w.ServerId, sound.Id))).IsNotNull();
    }

    [Test]
    public async Task La_url_fuerza_la_descarga_devuelve_los_mismos_bytes_y_caduca_a_los_5_minutos()
    {
        var w = await World.CreateAsync(factory);
        var wav = TestSounds.Wav(9_600);
        var sound = await AddOk(w, wav, "Nombre secreto");

        var before = DateTimeOffset.UtcNow;
        var response = await w.Member.Get($"{Sounds(w)}/{sound.Id}/audio");
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        var body = await response.ReadAsync<UrlBody>();

        await Assert.That((body.ExpiresAt - before).TotalMinutes).IsBetween(4.9, 5.1);
        var expires = System.Web.HttpUtility.ParseQueryString(new Uri(body.Url).Query)["X-Amz-Expires"];
        // X-Amz-Date va en segundos enteros y el SDK redondea la duración hacia arriba: puede salir 301.
        await Assert.That(int.Parse(expires!)).IsBetween(295, 301);
        await Assert.That(Uri.UnescapeDataString(body.Url)).DoesNotContain("secreto");

        var fetched = await S3.GetAsync(body.Url);
        await Assert.That(fetched.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(fetched.Content.Headers.ContentType?.MediaType).IsEqualTo("application/octet-stream");
        await Assert.That(fetched.Content.Headers.ContentDisposition?.DispositionType).IsEqualTo("attachment");
        await Assert.That(await fetched.Content.ReadAsByteArrayAsync()).IsEquivalentTo(wav, CollectionOrdering.Matching);
    }

    [Test]
    public async Task Un_expulsado_un_vetado_y_un_sonido_recien_borrado_dan_404_al_descargar()
    {
        var w = await World.CreateAsync(factory);
        var sound = await AddOk(w);
        var url = $"{Sounds(w)}/{sound.Id}/audio";

        await Assert.That((await w.Outsider.Get(url)).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That((await w.Owner.Delete($"{w.Base}/members/{w.Member.UserId}")).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That((await w.Member.Get(url)).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That((await w.Owner.Put($"{w.Base}/bans/{w.Admin.UserId}", new { })).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That((await w.Admin.Get(url)).StatusCode).IsEqualTo(HttpStatusCode.NotFound);

        await Assert.That((await w.Owner.Get(url)).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await w.Owner.Delete($"{Sounds(w)}/{sound.Id}");
        await Assert.That((await w.Owner.Get(url)).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
    }
}
