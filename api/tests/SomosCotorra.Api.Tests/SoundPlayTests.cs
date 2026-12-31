using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Channels;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Moderation;
using SomosCotorra.Api.Realtime;
using SomosCotorra.Api.Sounds;
using SomosCotorra.Api.Tests.Support;
using SomosCotorra.Api.Voice;
using StackExchange.Redis;
using TUnit.Assertions.Enums;
using static SomosCotorra.Api.Tests.Support.VoiceTestKit;

namespace SomosCotorra.Api.Tests;

/// <summary>Reproducir un sonido en el canal de voz (plan 021, incremento 2): envío dirigido, permisos y límites.</summary>
[ClassDataSource<ApiFactory>(Shared = SharedType.PerClass)]
[NotInParallel(nameof(SoundPlayTests))]
[ParallelGroup(Tandas.T3)]
public class SoundPlayTests(ApiFactory factory)
{
    /// <summary>Ventana que no vence durante una prueba: los límites se comprueban sin depender del reloj.</summary>
    private const string LongWindow = "600";

    private sealed record Room(World World, Guid ChannelId, Guid SoundId);

    private static async Task<ApiFactory> FactoryAsync(params (string Key, string Value)[] settings)
    {
        var f = new ApiFactory();
        foreach (var (key, value) in settings) f.Settings[key] = value;
        await f.InitializeAsync();
        return f;
    }

    /// <summary>La fila basta para reproducir: el audio lo pide cada cliente aparte.</summary>
    private static async Task<Guid> SeedSoundAsync(ApiFactory f, World w, string name = "Aplauso")
    {
        var sound = new ServerSound
        {
            Id = Guid.CreateVersion7(), ServerId = w.ServerId, Name = name, DurationMs = 100,
            CreatedById = w.Owner.UserId, CreatedAt = DateTimeOffset.UtcNow,
        };
        await f.WithDbAsync(async db =>
        {
            db.ServerSounds.Add(sound);
            await db.SaveChangesAsync();
        });
        return sound.Id;
    }

    /// <summary>Servidor con un canal de voz, un sonido y los usuarios indicados dentro del canal.</summary>
    private static async Task<Room> RoomAsync(ApiFactory f, params Who[] inside)
    {
        var w = await World.CreateAsync(f);
        var voice = await w.CreateChannelAsync();
        var sound = await SeedSoundAsync(f, w);
        foreach (var who in inside) await JoinAsync(f, voice.Id, w.As(who));
        return new Room(w, voice.Id, sound);
    }

    private static async Task JoinAsync(ApiFactory f, Guid channelId, Session user) =>
        await Assert.That(await PostWebhookAsync(f, Joined(channelId, user.UserId, "PA_" + user.UserId.ToString("N"))))
            .IsEqualTo(HttpStatusCode.OK);

    private static string PlayUrl(World w, object soundId) => $"{w.Base}/sounds/{soundId}/play";

    private static Task<HttpResponseMessage> Play(Room r, Session user) => user.Http.PostAsync(PlayUrl(r.World, r.SoundId), null);

    private static async Task Expect(Task<HttpResponseMessage> response, HttpStatusCode status) =>
        await Assert.That((await response).StatusCode).IsEqualTo(status);

    /// <summary>
    /// Envía una marca a la conexión por el mismo camino que los sonidos y espera a recibirla: lo enviado antes ya ha
    /// llegado, así que «no lo recibe» se comprueba sin esperas fijas. Devuelve cuántos sonidos le han llegado.
    /// </summary>
    private static async Task<int> SoundsReceivedAsync(ApiFactory f, HubProbe probe, Guid userId)
    {
        var mark = Guid.NewGuid();
        await f.Services.GetRequiredService<RealtimeNotifier>()
            .PublishToUsersAsync([userId], ChatEvents.SoundsChanged, new SoundsChangedEvent(mark));
        await probe.WaitForAsync(ChatEvents.SoundsChanged, p => p.GetProperty("serverId").GetGuid() == mark);
        return probe.Count(ChatEvents.SoundPlayed);
    }

    private static IDatabase Redis(ApiFactory f) => f.Services.GetRequiredService<IConnectionMultiplexer>().GetDatabase();
    private static string BudgetKey(ApiFactory f, Guid channelId) => $"{f.Settings["Redis:Prefix"]}:voice:sound-budget:{channelId:N}";

    /// <summary>Hace vencer ya la ventana del canal y espera a que Redis la retire.</summary>
    private static async Task ExpireWindowAsync(ApiFactory f, Guid channelId)
    {
        var db = Redis(f);
        await Assert.That(await db.KeyExpireAsync(BudgetKey(f, channelId), TimeSpan.FromMilliseconds(1))).IsTrue();
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (await db.KeyExistsAsync(BudgetKey(f, channelId)) && DateTime.UtcNow < deadline) await Task.Delay(5);
        await Assert.That(await db.KeyExistsAsync(BudgetKey(f, channelId))).IsFalse();
    }

    // ---- Envío a una lista de usuarios ----

    [Test]
    public async Task El_envio_dirigido_llega_a_todas_las_conexiones_de_la_lista_y_a_nadie_mas()
    {
        var w = await World.CreateAsync(factory);
        await using var first = await HubProbe.ConnectAsync(factory, w.Member);
        await using var second = await HubProbe.ConnectAsync(factory, w.Member);
        await using var admin = await HubProbe.ConnectAsync(factory, w.Admin);
        await using var owner = await HubProbe.ConnectAsync(factory, w.Owner);
        var payload = new SoundPlayedEvent(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());

        await factory.Services.GetRequiredService<RealtimeNotifier>()
            .PublishToUsersAsync([w.Member.UserId, w.Admin.UserId], ChatEvents.SoundPlayed, payload);

        foreach (var probe in new[] { first, second, admin })
        {
            var received = await probe.WaitForAsync(ChatEvents.SoundPlayed);
            await Assert.That(received.GetProperty("soundId").GetGuid()).IsEqualTo(payload.SoundId);
            await Assert.That(received.GetProperty("userId").GetGuid()).IsEqualTo(payload.UserId);
        }
        await Assert.That(await SoundsReceivedAsync(factory, owner, w.Owner.UserId)).IsEqualTo(0);
    }

    [Test]
    public async Task El_envio_sin_destinatarios_o_sin_conexiones_no_falla_ni_avisa()
    {
        var notifier = factory.Services.GetRequiredService<RealtimeNotifier>();
        var absent = Guid.NewGuid();

        await notifier.PublishToUsersAsync([], ChatEvents.SoundPlayed, new { });
        await notifier.PublishToUsersAsync([absent], ChatEvents.SoundPlayed, new { });

        await Assert.That(factory.Logs).DoesNotContain(l => l.Contains(absent.ToString()));
    }

    private sealed class Unserializable
    {
        public Unserializable Self => this;
    }

    [Test]
    public async Task Un_fallo_al_enviar_no_se_propaga_y_se_registra_solo_con_IDs()
    {
        var w = await World.CreateAsync(factory);
        await using var probe = await HubProbe.ConnectAsync(factory, w.Member);

        await factory.Services.GetRequiredService<RealtimeNotifier>()
            .PublishToUsersAsync([w.Member.UserId], ChatEvents.SoundPlayed, new Unserializable());

        var lines = factory.Logs.Where(l => l.Contains("No se pudo enviar") && l.Contains(w.Member.UserId.ToString())).ToList();
        await Assert.That(lines.Count).IsEqualTo(1);
        await Assert.That(lines[0]).DoesNotContain(w.Member.Email);
        await Assert.That(lines[0]).DoesNotContain("Miembro");
    }

    // ---- Límite del canal ----

    [Test]
    public async Task El_limite_del_canal_corta_en_el_maximo_no_afecta_a_otro_canal_y_vuelve_a_admitir_al_vencer()
    {
        var state = factory.Services.GetRequiredService<VoiceState>();
        var channel = Guid.NewGuid();
        var window = TimeSpan.FromMinutes(10);

        for (var i = 0; i < 3; i++) await Assert.That(await state.TryConsumeSoundBudgetAsync(channel, 3, window)).IsTrue();
        await Assert.That(await state.TryConsumeSoundBudgetAsync(channel, 3, window)).IsFalse();
        await Assert.That(await state.TryConsumeSoundBudgetAsync(Guid.NewGuid(), 3, window)).IsTrue();

        await ExpireWindowAsync(factory, channel);
        await Assert.That(await state.TryConsumeSoundBudgetAsync(channel, 3, window)).IsTrue();
    }

    [Test]
    public async Task La_clave_del_limite_siempre_tiene_caducidad_y_rechazar_no_la_alarga()
    {
        var state = factory.Services.GetRequiredService<VoiceState>();
        var channel = Guid.NewGuid();
        var window = TimeSpan.FromMinutes(10);
        var db = Redis(factory);
        var key = BudgetKey(factory, channel);

        await state.TryConsumeSoundBudgetAsync(channel, 1, window);
        var ttl = await db.KeyTimeToLiveAsync(key);
        await Assert.That(ttl > TimeSpan.Zero && ttl <= window).IsTrue();

        // Una clave que hubiera perdido la caducidad la recupera en la siguiente pulsación.
        await Assert.That(await db.KeyPersistAsync(key)).IsTrue();
        await state.TryConsumeSoundBudgetAsync(channel, 1, window);
        ttl = await db.KeyTimeToLiveAsync(key);
        await Assert.That(ttl is not null && ttl <= window).IsTrue();

        await db.KeyExpireAsync(key, TimeSpan.FromMinutes(2));
        await Assert.That(await state.TryConsumeSoundBudgetAsync(channel, 1, window)).IsFalse();
        await Assert.That(await db.KeyTimeToLiveAsync(key) <= TimeSpan.FromMinutes(2)).IsTrue();
    }

    [Test]
    public async Task Con_dos_conexiones_a_Redis_y_pulsaciones_a_la_vez_se_admiten_justo_las_del_limite()
    {
        await using var other = await ConnectionMultiplexer.ConnectAsync(factory.Settings["Redis:ConnectionString"]!);
        var first = factory.Services.GetRequiredService<VoiceState>();
        var second = new VoiceState(other, factory.Services.GetRequiredService<IOptions<RedisOptions>>());
        var channel = Guid.NewGuid();

        var results = await Task.WhenAll(Enumerable.Range(0, 200).Select(i =>
            (i % 2 == 0 ? first : second).TryConsumeSoundBudgetAsync(channel, 10, TimeSpan.FromMinutes(10))));

        await Assert.That(results.Count(admitted => admitted)).IsEqualTo(10);
    }

    // ---- Reproducir ----

    [Test]
    public async Task Los_del_canal_lo_reciben_incluido_quien_pulsa_y_el_evento_dice_quien()
    {
        var r = await RoomAsync(factory, Who.Member, Who.Admin);
        var w = r.World;
        await using var member = await HubProbe.ConnectAsync(factory, w.Member);
        await using var secondTab = await HubProbe.ConnectAsync(factory, w.Member);
        await using var admin = await HubProbe.ConnectAsync(factory, w.Admin);
        await using var owner = await HubProbe.ConnectAsync(factory, w.Owner); // miembro, fuera de la llamada

        await Expect(Play(r, w.Member), HttpStatusCode.NoContent);

        foreach (var probe in new[] { member, secondTab, admin })
        {
            var payload = await probe.WaitForAsync(ChatEvents.SoundPlayed);
            await Assert.That(payload.EnumerateObject().Select(p => p.Name)).IsEquivalentTo(new[] { "serverId", "channelId", "soundId", "userId" });
            await Assert.That(payload.GetProperty("userId").GetGuid()).IsEqualTo(w.Member.UserId);
            await Assert.That(payload.GetProperty("serverId").GetGuid()).IsEqualTo(w.ServerId);
            await Assert.That(payload.GetProperty("channelId").GetGuid()).IsEqualTo(r.ChannelId);
            await Assert.That(payload.GetProperty("soundId").GetGuid()).IsEqualTo(r.SoundId);
        }
        await Assert.That(await SoundsReceivedAsync(factory, owner, w.Owner.UserId)).IsEqualTo(0);
    }

    [Test]
    public async Task Cada_canal_oye_solo_lo_suyo_tambien_en_un_canal_cifrado_y_con_silencio_propio()
    {
        var r = await RoomAsync(factory, Who.Admin);
        var w = r.World;
        var created = await w.Owner.Post($"{w.Base}/channels", new { name = "cifrado", type = "Voice", e2ee = true });
        var encrypted = (await created.ReadAsync<ChannelResponse>()).Id;
        await JoinAsync(factory, encrypted, w.Member);
        await Expect(w.Member.Put($"{w.Base}/voice/me", new { selfMute = true, selfDeaf = false }), HttpStatusCode.NoContent);
        await using var member = await HubProbe.ConnectAsync(factory, w.Member);
        await using var admin = await HubProbe.ConnectAsync(factory, w.Admin);

        await Expect(Play(r, w.Member), HttpStatusCode.NoContent);

        var payload = await member.WaitForAsync(ChatEvents.SoundPlayed);
        await Assert.That(payload.GetProperty("channelId").GetGuid()).IsEqualTo(encrypted);
        await Assert.That(payload.GetProperty("userId").GetGuid()).IsEqualTo(w.Member.UserId);
        await Assert.That(await SoundsReceivedAsync(factory, admin, w.Admin.UserId)).IsEqualTo(0);
    }

    [Test]
    public async Task Cada_pulsacion_dice_su_autor_y_quien_pulsa_con_dos_pestanas_lo_recibe_en_las_dos()
    {
        var r = await RoomAsync(factory, Who.Member, Who.Admin);
        var w = r.World;
        await using var member = await HubProbe.ConnectAsync(factory, w.Member);
        await using var secondTab = await HubProbe.ConnectAsync(factory, w.Member);
        await using var admin = await HubProbe.ConnectAsync(factory, w.Admin);

        foreach (var who in new[] { w.Member, w.Admin })
        {
            await Expect(Play(r, who), HttpStatusCode.NoContent);
            foreach (var probe in new[] { member, secondTab, admin })
                await probe.WaitForAsync(ChatEvents.SoundPlayed, p => p.GetProperty("userId").GetGuid() == who.UserId);
        }

        foreach (var (probe, userId) in new[] { (member, w.Member.UserId), (secondTab, w.Member.UserId), (admin, w.Admin.UserId) })
            await Assert.That(await SoundsReceivedAsync(factory, probe, userId)).IsEqualTo(2);
    }

    [Test]
    public async Task El_autor_sale_de_la_sesion_aunque_el_cliente_mande_otro_y_fuera_del_canal_no_llega()
    {
        var r = await RoomAsync(factory, Who.Member, Who.Admin);
        var w = r.World;
        await using var admin = await HubProbe.ConnectAsync(factory, w.Admin);
        await using var owner = await HubProbe.ConnectAsync(factory, w.Owner); // miembro, fuera de la llamada

        await Expect(w.Member.Post($"{PlayUrl(w, r.SoundId)}?userId={w.Owner.UserId}", new { userId = w.Owner.UserId }), HttpStatusCode.NoContent);

        var payload = await admin.WaitForAsync(ChatEvents.SoundPlayed);
        await Assert.That(payload.GetProperty("userId").GetGuid()).IsEqualTo(w.Member.UserId);
        await Assert.That(await SoundsReceivedAsync(factory, owner, w.Owner.UserId)).IsEqualTo(0);
        await Assert.That(factory.Logs).DoesNotContain(l => l.Contains(w.Member.Email));
    }

    [Test]
    public async Task Fuera_de_la_llamada_ensordecido_o_silenciado_por_un_moderador_no_se_emite_nada()
    {
        var r = await RoomAsync(factory, Who.Member, Who.Admin);
        var w = r.World;
        await using var admin = await HubProbe.ConnectAsync(factory, w.Admin);

        await Expect(Play(r, w.Owner), HttpStatusCode.Conflict); // miembro que no está en la llamada

        // Estar en la llamada de OTRO servidor no vale.
        var other = await RoomAsync(factory);
        await factory.AddMemberAsync(other.World.ServerId, w.Owner, SomosCotorra.Api.Servers.ServerRole.Member);
        await JoinAsync(factory, other.ChannelId, w.Owner);
        await Expect(Play(r, w.Owner), HttpStatusCode.Conflict);

        await Expect(w.Member.Put($"{w.Base}/voice/me", new { selfMute = false, selfDeaf = true }), HttpStatusCode.NoContent);
        await Expect(Play(r, w.Member), HttpStatusCode.Conflict);
        await Expect(w.Member.Put($"{w.Base}/voice/me", new { selfMute = false, selfDeaf = false }), HttpStatusCode.NoContent);

        // Manda la tabla: el silencio vale aunque la copia de Redis todavía no lo refleje.
        await factory.WithDbAsync(async db =>
        {
            db.VoiceMutes.Add(new VoiceMute
            {
                ServerId = w.ServerId, UserId = w.Member.UserId, MutedById = w.Owner.UserId, CreatedAt = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync();
        });
        await Expect(Play(r, w.Member), HttpStatusCode.Forbidden);

        await Assert.That(await SoundsReceivedAsync(factory, admin, w.Admin.UserId)).IsEqualTo(0);
    }

    [Test]
    public async Task Sin_sesion_ajeno_sonido_de_otro_servidor_borrado_o_ID_mal_formado_no_emiten_nada()
    {
        var r = await RoomAsync(factory, Who.Member);
        var w = r.World;
        var other = await RoomAsync(factory);
        await JoinAsync(factory, r.ChannelId, w.Outsider); // figura en Redis sin ser miembro
        await using var member = await HubProbe.ConnectAsync(factory, w.Member);

        await Expect(factory.CreateAnonymous().PostAsync(PlayUrl(w, r.SoundId), null), HttpStatusCode.Unauthorized);
        await Expect(Play(r, w.Outsider), HttpStatusCode.NotFound);
        foreach (var bad in new object[] { other.SoundId, Guid.NewGuid(), "no-es-un-id" })
            await Expect(w.Member.Http.PostAsync(PlayUrl(w, bad), null), HttpStatusCode.NotFound);
        await Expect(w.Admin.Delete($"{w.Base}/sounds/{r.SoundId}"), HttpStatusCode.NoContent);
        await Expect(Play(r, w.Member), HttpStatusCode.NotFound);

        await Assert.That(await SoundsReceivedAsync(factory, member, w.Member.UserId)).IsEqualTo(0);
    }

    [Test]
    [Arguments(false)]
    [Arguments(true)]
    public async Task Un_expulsado_o_vetado_que_sigue_en_Redis_ni_pulsa_ni_recibe(bool ban)
    {
        var r = await RoomAsync(factory, Who.Member, Who.Admin);
        var w = r.World;
        await using var expelled = await HubProbe.ConnectAsync(factory, w.Member);
        await using var admin = await HubProbe.ConnectAsync(factory, w.Admin);

        await Expect(ban
            ? w.Owner.Put($"{w.Base}/bans/{w.Member.UserId}", new { })
            : w.Owner.Delete($"{w.Base}/members/{w.Member.UserId}"), HttpStatusCode.NoContent);
        var state = factory.Services.GetRequiredService<VoiceState>();
        await state.JoinAsync(r.ChannelId, w.Member.UserId, "Miembro", "PA_rezagado", 9_000);
        await Assert.That(await state.IsInAsync(r.ChannelId, w.Member.UserId)).IsTrue();

        await Expect(Play(r, w.Member), HttpStatusCode.NotFound);
        await Expect(Play(r, w.Admin), HttpStatusCode.NoContent);

        await admin.WaitForAsync(ChatEvents.SoundPlayed);
        await Assert.That(await SoundsReceivedAsync(factory, expelled, w.Member.UserId)).IsEqualTo(0);
    }

    [Test]
    public async Task Si_Redis_falla_la_peticion_da_500_sin_detalles_y_no_suena()
    {
        var r = await RoomAsync(factory, Who.Member);
        var w = r.World;
        await using var member = await HubProbe.ConnectAsync(factory, w.Member);

        async Task Fails()
        {
            var response = await Play(r, w.Member);
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.InternalServerError);
            var body = await response.Content.ReadAsStringAsync();
            await Assert.That(body).DoesNotContain("Redis");
            await Assert.That(body).DoesNotContain("integer");
        }

        // El contador del canal, con un valor que no es un número: el script falla.
        await Redis(factory).StringSetAsync(BudgetKey(factory, r.ChannelId), "no-es-un-numero", TimeSpan.FromMinutes(1));
        await Fails();
        // El estado de la sala, con otro tipo de dato: no se puede saber dónde está el usuario.
        await Redis(factory).StringSetAsync($"{factory.Settings["Redis:Prefix"]}:voice:room:{r.ChannelId:N}", "roto", TimeSpan.FromMinutes(1));
        await Fails();

        await Assert.That(await SoundsReceivedAsync(factory, member, w.Member.UserId)).IsEqualTo(0);
    }

    [Test]
    public async Task Reproducir_no_registra_el_nombre_del_sonido_ni_el_correo()
    {
        var w = await World.CreateAsync(factory);
        var voice = await w.CreateChannelAsync();
        const string secretName = "Sonido-que-no-debe-registrarse";
        var r = new Room(w, voice.Id, await SeedSoundAsync(factory, w, secretName));
        await JoinAsync(factory, voice.Id, w.Member);

        await Expect(Play(r, w.Member), HttpStatusCode.NoContent);

        await Assert.That(factory.Logs).DoesNotContain(l => l.Contains(secretName) || l.Contains(w.Member.Email));
    }

    // ---- Límites al reproducir ----

    [Test]
    public async Task Cada_persona_tiene_cinco_pulsaciones_por_ventana_por_defecto_y_no_gastan_las_de_los_demas()
    {
        await using var f = await FactoryAsync(("RateLimiting:Enabled", "true"), ("RateLimiting:SoundPlayWindowSeconds", LongWindow));
        var r = await RoomAsync(f, Who.Member, Who.Admin);
        await using var member = await HubProbe.ConnectAsync(f, r.World.Member);

        for (var i = 0; i < 5; i++) await Expect(Play(r, r.World.Member), HttpStatusCode.NoContent);
        await Expect(Play(r, r.World.Member), HttpStatusCode.TooManyRequests);
        await Assert.That(await SoundsReceivedAsync(f, member, r.World.Member.UserId)).IsEqualTo(5);
        await Expect(Play(r, r.World.Admin), HttpStatusCode.NoContent);
    }

    [Test]
    public async Task El_limite_por_persona_configurado_surte_efecto_y_su_rechazo_no_gasta_el_del_canal()
    {
        await using var f = await FactoryAsync(
            ("RateLimiting:Enabled", "true"), ("RateLimiting:SoundPlayPermitLimit", "1"),
            ("RateLimiting:SoundPlayWindowSeconds", LongWindow),
            ("Sounds:ChannelPlayPermitLimit", "2"), ("Sounds:ChannelPlayWindowSeconds", LongWindow));
        var r = await RoomAsync(f, Who.Member, Who.Admin, Who.Owner);

        await Expect(Play(r, r.World.Member), HttpStatusCode.NoContent);
        await Expect(Play(r, r.World.Member), HttpStatusCode.TooManyRequests);
        await Expect(Play(r, r.World.Admin), HttpStatusCode.NoContent);
        await Expect(Play(r, r.World.Owner), HttpStatusCode.TooManyRequests); // ahora sí, el del canal
    }

    [Test]
    public async Task El_canal_admite_diez_por_ventana_por_defecto_entre_varias_personas()
    {
        await using var f = await FactoryAsync(("Sounds:ChannelPlayWindowSeconds", LongWindow));
        var r = await RoomAsync(f, Who.Member, Who.Admin, Who.Owner);
        await using var owner = await HubProbe.ConnectAsync(f, r.World.Owner);
        Who[] people = [Who.Member, Who.Admin, Who.Owner];

        for (var i = 0; i < 10; i++) await Expect(Play(r, r.World.As(people[i % 3])), HttpStatusCode.NoContent);
        var rejected = await Play(r, r.World.Admin);
        await Assert.That(rejected.StatusCode).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(rejected.Content.Headers.ContentType?.MediaType).IsEqualTo("application/problem+json");
        await Assert.That(await SoundsReceivedAsync(f, owner, r.World.Owner.UserId)).IsEqualTo(10);

        await ExpireWindowAsync(f, r.ChannelId);
        await Expect(Play(r, r.World.Admin), HttpStatusCode.NoContent);
    }

    [Test]
    public async Task Una_pulsacion_rechazada_por_otro_motivo_no_gasta_el_limite_del_canal()
    {
        await using var f = await FactoryAsync(("Sounds:ChannelPlayPermitLimit", "1"), ("Sounds:ChannelPlayWindowSeconds", LongWindow));
        var r = await RoomAsync(f, Who.Member, Who.Admin);
        var w = r.World;

        await Expect(w.Member.Http.PostAsync(PlayUrl(w, Guid.NewGuid()), null), HttpStatusCode.NotFound);
        await Expect(Play(r, w.Outsider), HttpStatusCode.NotFound);
        await Expect(w.Member.Put($"{w.Base}/voice/me", new { selfMute = true, selfDeaf = true }), HttpStatusCode.NoContent);
        await Expect(Play(r, w.Member), HttpStatusCode.Conflict);
        await Expect(w.Owner.Put($"{w.Base}/voice/mutes/{w.Member.UserId}", new { }), HttpStatusCode.NoContent);
        await Expect(w.Member.Put($"{w.Base}/voice/me", new { selfMute = false, selfDeaf = false }), HttpStatusCode.NoContent);
        await Expect(Play(r, w.Member), HttpStatusCode.Forbidden);
        await Assert.That(await Redis(f).KeyExistsAsync(BudgetKey(f, r.ChannelId))).IsFalse();

        await Expect(Play(r, w.Admin), HttpStatusCode.NoContent);
        await Expect(Play(r, w.Admin), HttpStatusCode.TooManyRequests);
    }

    [Test]
    public async Task Pulsaciones_a_la_vez_no_pasan_del_limite_del_canal()
    {
        await using var f = await FactoryAsync(("Sounds:ChannelPlayPermitLimit", "3"), ("Sounds:ChannelPlayWindowSeconds", LongWindow));
        var r = await RoomAsync(f, Who.Member);
        await using var member = await HubProbe.ConnectAsync(f, r.World.Member);

        var responses = await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => Play(r, r.World.Member)));

        await Assert.That(responses.Count(x => x.StatusCode == HttpStatusCode.NoContent)).IsEqualTo(3);
        await Assert.That(responses.Count(x => x.StatusCode == HttpStatusCode.TooManyRequests)).IsEqualTo(17);
        await Assert.That(await SoundsReceivedAsync(f, member, r.World.Member.UserId)).IsEqualTo(3);
    }

    [Test]
    public async Task El_limite_del_canal_y_el_evento_son_comunes_a_dos_instancias()
    {
        await using var a = await FactoryAsync(("Sounds:ChannelPlayPermitLimit", "2"), ("Sounds:ChannelPlayWindowSeconds", LongWindow));
        _ = a.Server;
        await using var b = new ApiFactory();
        foreach (var (key, value) in a.Settings) b.Settings[key] = value;
        _ = b.Server;
        var r = await RoomAsync(a, Who.Member);
        await using var memberOnB = await HubProbe.ConnectAsync(b, r.World.Member);
        var viaB = b.CreateAnonymous();
        viaB.DefaultRequestHeaders.Authorization = new("Bearer", r.World.Member.AccessToken);

        await Expect(Play(r, r.World.Member), HttpStatusCode.NoContent);
        await memberOnB.WaitForAsync(ChatEvents.SoundPlayed);
        await Expect(viaB.PostAsync(PlayUrl(r.World, r.SoundId), null), HttpStatusCode.NoContent);
        await Expect(viaB.PostAsync(PlayUrl(r.World, r.SoundId), null), HttpStatusCode.TooManyRequests);
        await Expect(Play(r, r.World.Member), HttpStatusCode.TooManyRequests);
    }

    // ---- Opciones ----

    [Test]
    public async Task Sin_configurar_nada_valen_24_sonidos_5_por_persona_y_10_por_canal_cada_10_segundos()
    {
        var sounds = factory.Services.GetRequiredService<IOptions<SoundOptions>>().Value;
        var limits = factory.Services.GetRequiredService<IOptions<RateLimitingOptions>>().Value;

        await Assert.That(sounds.MaxPerServer).IsEqualTo(24);
        await Assert.That((sounds.ChannelPlayPermitLimit, sounds.ChannelPlayWindowSeconds)).IsEqualTo((10, 10));
        await Assert.That((limits.SoundPlayPermitLimit, limits.SoundPlayWindowSeconds)).IsEqualTo((5, 10));
    }

    [Test]
    public async Task La_cuota_configurada_surte_efecto()
    {
        await using var f = await FactoryAsync(("Sounds:MaxPerServer", "1"));
        var w = await World.CreateAsync(f);
        var body = JsonSerializer.Serialize(new { name = "Otro", audio = Convert.ToBase64String(TestSounds.Wav()) });
        await SeedSoundAsync(f, w);

        var list = await (await w.Member.Get($"{w.Base}/sounds")).ReadAsync<SoundListResponse>();
        await Assert.That(list.Max).IsEqualTo(1);
        await Expect(w.Admin.Http.PostAsync($"{w.Base}/sounds", new StringContent(body, Encoding.UTF8, "application/json")),
            HttpStatusCode.Conflict);
    }

    [Test]
    [Arguments("Sounds:MaxPerServer", "0")]
    [Arguments("Sounds:MaxPerServer", "-1")]
    [Arguments("Sounds:ChannelPlayPermitLimit", "0")]
    [Arguments("Sounds:ChannelPlayWindowSeconds", "-1")]
    [Arguments("RateLimiting:SoundPlayPermitLimit", "0")]
    [Arguments("RateLimiting:SoundPlayWindowSeconds", "0")]
    public async Task Un_limite_que_no_es_positivo_impide_arrancar(string key, string value)
    {
        await using var f = await FactoryAsync((key, value));

        var error = await Assert.That(() => f.CreateClient()).Throws<OptionsValidationException>();
        await Assert.That(error!.Message).Contains("positivos");
    }
}
