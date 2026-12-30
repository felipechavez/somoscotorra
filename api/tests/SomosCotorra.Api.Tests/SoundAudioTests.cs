using SomosCotorra.Api.Sounds;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>Validador del WAV (función pura; la categoría 6 no aplica).</summary>
public class SoundAudioTests
{
    [Test]
    public async Task Un_wav_canonico_da_su_duracion()
    {
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(48_000))).IsEqualTo(1000);
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(4_800))).IsEqualTo(100);
    }

    [Test]
    [Arguments(0, "RIFF")]
    [Arguments(4, "tamaño RIFF")]
    [Arguments(8, "WAVE")]
    [Arguments(12, "fmt")]
    [Arguments(16, "tamaño de fmt")]
    [Arguments(20, "formato")]
    [Arguments(22, "canales")]
    [Arguments(24, "frecuencia")]
    [Arguments(28, "bytes por segundo")]
    [Arguments(32, "alineación")]
    [Arguments(34, "bits")]
    [Arguments(36, "data")]
    [Arguments(40, "tamaño de data")]
    public async Task Cada_campo_de_la_cabecera_alterado_se_rechaza(int offset, string field)
    {
        var wav = TestSounds.Wav();
        wav[offset] ^= 0x01;
        await Assert.That(SoundAudio.DurationMs(wav)).IsNull().Because(field);
    }

    [Test]
    public async Task Limites_de_duracion_cinco_segundos_una_muestra_mas_una_sola_ninguna_y_bytes_impares()
    {
        var exact = TestSounds.Wav(TestSounds.FiveSeconds);
        await Assert.That(exact.Length).IsEqualTo(480_044);
        await Assert.That(SoundAudio.DurationMs(exact)).IsEqualTo(5000);
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(TestSounds.FiveSeconds + 1))).IsNull();
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(1))).IsEqualTo(1);
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(0))).IsNull();

        var odd = TestSounds.Wav(10)[..^1];
        TestSounds.U32(odd, 4, (uint)(odd.Length - 8));
        TestSounds.U32(odd, 40, (uint)(odd.Length - 44));
        await Assert.That(SoundAudio.DurationMs(odd)).IsNull();
    }

    [Test]
    public async Task Entradas_vacias_truncadas_o_con_tamanos_enormes_se_rechazan_sin_excepcion()
    {
        var wav = TestSounds.Wav(2);
        for (var length = 0; length <= 44; length++)
            await Assert.That(SoundAudio.DurationMs(wav.AsSpan(0, length))).IsNull();

        foreach (var offset in new[] { 4, 40 })
        {
            foreach (var huge in new[] { uint.MaxValue, 0x8000_0000u, (uint)int.MaxValue })
            {
                var copy = TestSounds.Wav();
                TestSounds.U32(copy, offset, huge);
                await Assert.That(SoundAudio.DurationMs(copy)).IsNull();
            }
        }
    }

    [Test]
    public async Task Otros_formatos_bloques_anadidos_y_tamanos_falsos_se_rechazan()
    {
        var mp3 = new byte[400];
        "ID3"u8.CopyTo(mp3);
        var ogg = new byte[400];
        "OggS"u8.CopyTo(ogg);
        await Assert.That(SoundAudio.DurationMs(mp3)).IsNull();
        await Assert.That(SoundAudio.DurationMs(ogg)).IsNull();
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(channels: 2))).IsNull();
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(sampleRate: 44_100))).IsNull();
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(bits: 8))).IsNull();
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(bits: 24))).IsNull();
        await Assert.That(SoundAudio.DurationMs(TestSounds.Wav(bits: 32, format: 3))).IsNull();

        // Un bloque añadido detrás de los datos, aunque el tamaño RIFF lo cuente.
        var extra = new byte[TestSounds.Wav().Length + 12];
        TestSounds.Wav().CopyTo(extra, 0);
        "LIST"u8.CopyTo(extra.AsSpan(extra.Length - 12));
        TestSounds.U32(extra, extra.Length - 8, 4);
        TestSounds.U32(extra, 4, (uint)(extra.Length - 8));
        await Assert.That(SoundAudio.DurationMs(extra)).IsNull();

        // Declara menos datos de los que hay (ocultaría duración) o más.
        foreach (var delta in new[] { -2, 2 })
        {
            var lie = TestSounds.Wav();
            TestSounds.U32(lie, 40, (uint)(lie.Length - 44 + delta));
            await Assert.That(SoundAudio.DurationMs(lie)).IsNull();
        }
    }
}
