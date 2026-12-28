<#ftl output_format="HTML">
<#-- Una sola imagen, el logo, sin hojas de estilo ni datos del usuario (RF-07, ficha 018). El logo sale del origen de Keycloak, nunca del enlace: así la clave no llega a la URL de la imagen. Los estilos van en línea: es lo que admiten los clientes. -->
<!DOCTYPE html>
<html lang="${locale.language}" dir="${ltr?then('ltr','rtl')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
</head>
<body style="margin:0; padding:0; background-color:#f2f3f5; font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f2f3f5;">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px; font-family:Arial,Helvetica,sans-serif;">
<tr><td style="padding:22px 32px; background-color:#111114; border-radius:16px 16px 0 0;">
<table role="presentation" cellpadding="0" cellspacing="0">
<tr>
<td><img src="${url.resourcesUrl?keep_before('/idp/')}/images/cotorra-isotipo-128.png" alt="" width="40" height="40" style="display:block; border:0; border-radius:10px;"></td>
<td style="padding-left:12px; font-size:24px; font-weight:bold; color:#f4f4f6;">Cotorra</td>
</tr>
</table>
</td></tr>
<tr><td style="padding:32px 32px 28px; background-color:#ffffff;">
<h1 style="margin:0 0 12px; font-size:28px; line-height:1.2; color:#111114;">${msg("cotorraResetTitle")}</h1>
<p style="margin:0 0 26px; font-size:16px; line-height:1.5; color:#3d434b;">${msg("cotorraResetIntro")}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td align="center" style="background-color:#c6f36b; border-radius:10px;"><a href="${link}" style="display:block; padding:16px 20px; font-size:16px; font-weight:bold; color:#111114; text-decoration:none;">${msg("cotorraResetAction")}</a></td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:26px;">
<tr><td style="padding:16px 18px; background-color:#f5f7f0; border-left:4px solid #c6f36b; border-radius:8px; font-size:14px; line-height:1.5; color:#3d434b;">
<p style="margin:0 0 10px;">${msg("cotorraResetExpiry", linkExpirationFormatter(linkExpiration))}</p>
<p style="margin:0;">${msg("cotorraResetSecondFactor")}</p>
</td></tr>
</table>
<p style="margin:22px 0 0; font-size:14px; line-height:1.5; color:#3d434b;">${msg("cotorraResetIgnore")}</p>
</td></tr>
<tr><td style="padding:18px 32px 24px; background-color:#ffffff; border-top:1px solid #e6e8eb; border-radius:0 0 16px 16px; font-size:12px; line-height:1.5; color:#57606a;">${msg("cotorraResetFallback")} <a href="${link}" style="color:#111114; text-decoration:underline;">${msg("cotorraResetFallbackLink")}</a>.</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
