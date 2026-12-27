<#ftl output_format="HTML">
<#-- Sin imágenes, hojas de estilo ni datos del usuario (RF-07). Los estilos van en línea: es lo que admiten los clientes. -->
<!DOCTYPE html>
<html lang="${locale.language}" dir="${ltr?then('ltr','rtl')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
</head>
<body style="margin:0; padding:24px 12px; background-color:#f2f3f5; font-family:Arial,Helvetica,sans-serif; color:#1f2328;">
<div style="max-width:480px; margin:0 auto; padding:28px 24px; background-color:#ffffff; border-radius:12px; font-size:15px; line-height:1.5;">
<p style="margin:0 0 20px; font-size:22px; font-weight:bold; color:#111114;">Cotorra</p>
<p style="margin:0 0 20px;">${msg("cotorraResetIntro")}</p>
<p style="margin:0 0 20px;"><a href="${link}" style="display:inline-block; padding:12px 20px; background-color:#c6f36b; color:#111114; border-radius:8px; font-weight:bold; text-decoration:none;">${msg("cotorraResetAction")}</a></p>
<p style="margin:0 0 14px;">${msg("cotorraResetExpiry", linkExpirationFormatter(linkExpiration))}</p>
<p style="margin:0 0 14px;">${msg("cotorraResetSecondFactor")}</p>
<p style="margin:0 0 20px;">${msg("cotorraResetIgnore")}</p>
<p style="margin:0; font-size:12px; color:#57606a;">${msg("cotorraResetCopy")}<br><span style="word-break:break-all;">${link}</span></p>
</div>
</body>
</html>
