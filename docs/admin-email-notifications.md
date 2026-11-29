# ConfiCel admin email notifications

This branch adds two internal alerts. It does not change the customer-facing Supabase Auth SMTP configuration.

## Events

- `customer_verified`: requested by the browser only after Supabase returns a verified session from signup/OTP verification. The Pages Function independently validates the bearer token and `email_confirmed_at`.
- `payment_captured`: sent by the payment verification function only after Razorpay reports a captured payment and Supabase successfully activates the plan.

Both events use a unique `event_key` in `public.conficel_admin_notification_log` to avoid repeat alerts. A delivery failure releases the key so a later request can retry. Admin email failure never reverses account verification or payment activation.

## Supabase SQL

Run `supabase/sql/admin-notification-log.sql` once in the Supabase SQL Editor for the ConfiCel project. The table has RLS enabled and intentionally has no client policies; only the service-role key used by Pages Functions can access it.

## Cloudflare Pages variables and secrets

Add these to the **Preview** environment first:

| Name | Type | Value |
|---|---|---|
| `ADMIN_NOTIFICATION_EMAIL` | Text | `newconficel@gmail.com` |
| `SMTP_HOST` | Text | `smtpout.secureserver.net` |
| `SMTP_PORT` | Text | `465` |
| `SMTP_USERNAME` | Text | `noreply@conficel.com` |
| `SMTP_FROM` | Text | `noreply@conficel.com` |
| `SMTP_FROM_NAME` | Text | `ConfiCel` |
| `SMTP_PASSWORD` | Secret | The mailbox password for `noreply@conficel.com` |

Do not copy the masked password from the Supabase dashboard; the dots are only a display mask. Do not put credentials in GitHub or chat. Keep existing Supabase and Razorpay variables unchanged.

## Runtime note

The SMTP helper uses Cloudflare Workers' `cloudflare:sockets` API with implicit TLS on port 465. Pages Functions execute on the Workers runtime. Verify the Preview deployment and actual delivery before adding these variables to Production.
