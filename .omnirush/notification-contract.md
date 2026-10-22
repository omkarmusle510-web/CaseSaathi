# Local notification implementation contract

All new owner APIs require authenticatedContext(request) (including the memory-only app unlock token). No provider secret or device token may be returned to clients. No real provider calls, credentials, deployments, or migration execution during implementation.

## Ownership
- T1 owns new migration 202610210012_notification_channels.sql, _shared/notification-engine.ts, functions/notifications/index.ts, notification-dispatch/index.ts, twilio-status/index.ts, config.toml, and tests/notification_jobs.test.ts. No edits to security/index.ts or existing migration 011.
- T2 owns _shared/notification-providers.ts, _shared/notifications.ts (legacy SMS wrapper), tests/notification_providers.test.ts, tests/notifications.test.ts. No package.json.
- T3 owns src/** and tests/notification_ui.test.ts (no package.json).
- T4 owns mobile/** including dependencies/native push configuration/tests (no unrelated Gradle fixes).
- Parent owns security/index.ts integration, invitation SQL 013, shared supabase/http adjustments, docs, test commands and integration checks.

## Providers (T2 exports from _shared/notification-providers.ts)
type DeliveryState = 'queued'|'provider_accepted'|'sent'|'delivered'|'failed'|'unconfirmed';
type ProviderResult = {status:DeliveryState;provider:string;providerMessageId?:string;errorCode?:string;retryable:boolean;retryAfterSeconds?:number;invalidToken?:boolean};
type ProviderOptions = {getEnv?:(name:string)=>string|undefined;fetchImpl?:typeof fetch;timeoutMs?:number;now?:()=>number};
sendWhatsApp({to:string,contentVariables:Record<string,string>,callbackUrl:string,optedIn:boolean,template?:'emergency'|'verification'|'support'},options?):Promise<ProviderResult>
sendFcmPush({token:string,notificationId:string},options?):Promise<ProviderResult>
sendEmailFallback({to:string,notificationId:string,optedIn:boolean,idempotencyKey:string},options?):Promise<ProviderResult>
sendExplicitSms({to:string,body:string,optedIn:boolean,callbackUrl?:string},options?):Promise<ProviderResult>
verifyTwilioSignature({url:string,params:URLSearchParams,signature:string,authToken:string}):Promise<boolean>
mapTwilioStatus(status:string):DeliveryState|null
canTransitionDelivery(from:DeliveryState,to:DeliveryState):boolean
notificationCapabilities(getEnv?):{whatsapp:{available:boolean,reason?:string},push:{available:boolean,reason?:string},email:{available:boolean,reason?:string},sms:{available:boolean,reason?:string}}

Provider configuration: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM, TWILIO_WHATSAPP_CONTENT_SID. Additional verification/support templates TWILIO_WHATSAPP_VERIFY_CONTENT_SID and TWILIO_WHATSAPP_SUPPORT_CONTENT_SID; never reuse emergency template for arbitrary text. ZENOM_TWILIO_STATUS_CALLBACK_URL exact public HTTPS callback base, no query. Explicit SMS requires ZENOM_ENABLE_SMS=true and TWILIO_FROM_NUMBER. FCM uses FIREBASE_SERVICE_ACCOUNT_JSON (project_id,client_email,private_key); scope firebase.messaging; OAuth2 RS256 assertion, fixed Google endpoints. Optional email via ZENOM_EMAIL_PROVIDER=resend, RESEND_API_KEY, ZENOM_EMAIL_FROM. No configuration implies unavailable/failed, not success. No new real accounts created.

WhatsApp emergency template variables: 1 event UTC timestamp, 2 short non-secret reference, 3 'Please contact the person who invited you directly.', 4 'Location unavailable.' or event-specific coordinates (only prior consent + fresh valid fix). No owner names, case data, evidence, safety plans or links to private records. Push and email ALWAYS generic: title 'Zenom', body 'You have a new notification. Open Zenom to review it.' Push data only {notification_id:<opaque uuid>}; no reference/location/event type. No raw provider error messages.

## Database and engine (T1)
Add trusted_contacts.whatsapp_opt_in_at and sms_opt_in_at, default null, recipient-controlled (parent acceptance integration). Do not let owner set these true.
Add emergency_events.notification_reference (short, non-secret random code, NOT an access token). Keep original hashed reference and PIN SQL unchanged. Trigger only AFTER INSERT on emergency_events atomically creates unique owner inbox and per-recipient/channel jobs; no triggers on evidence/cases/timeline. No historical backfill/sending.
Preferences fields: whatsappEnabled true, pushEnabled false, emailFallbackEnabled false, smsEnabled false. Inbox always persists regardless of preferences or provider failures. Owner email fallback only when every owner push has definitively failed/unavailable or no push devices/enabled; never when any push accepted/delivered/unconfirmed. Only verified Supabase account email, not arbitrary client-supplied addresses.
New tables: owner notification inbox, preferences, service-only device token records, unique jobs keyed event+recipient+channel, append-only delivery attempts, callback dedupe records. Owner API explicit owner scoping plus restrictive RLS. Do not leak raw tokens through selects. Checks for revoked/expired device, revoked/pending/unverified contact, and current preference/opt-in AGAIN at dispatch. Max 3 attempts with bounded backoff and retry-after. Atomic claim+attempt persisted before outbound call (SKIP LOCKED/CAS). Crashed leases or ambiguous send => unconfirmed, not blind resend. Only explicit retryable non-accepted rejection retries. Callback id tied to unique attempt, AccountSid/MessageSid validation; monotonic state/replay protection. No provider-specific callbacks for FCM/email: remain provider_accepted. DB errors never authorize an unrecorded send.
Engine export processNotificationJobs(db,options?:{ownerId?:string,eventId?:string,limit?:number,providers?:...}):Promise<safe summary>. Worker via secret bearer ZENOM_NOTIFICATION_DISPATCH_SECRET, fail closed on missing secret. No scheduler created. Parent calls processNotificationJobs after event creation and location submission; use all due jobs for owner/event. Safe background best effort plus external worker required for durable retries.

## Owner API (T1 implements; T3/T4 consume)
POST Edge Function 'notifications' JSON action:
- inbox_list {limit?:number,cursor?:{createdAt:string,id:string}} => {notifications:[{id,type,title,body,createdAt,readAt,acknowledgedAt,referenceCode}],unreadCount:number,nextCursor:object|null}
- inbox_update {notificationId:string,read?:boolean,acknowledged?:boolean} => {notification:<safe projection>}; acknowledgement monotonic true, does not trigger delivery.
- preferences_get / preferences_update {whatsappEnabled?:boolean,pushEnabled?:boolean,emailFallbackEnabled?:boolean,smsEnabled?:boolean} => {preferences:{...},capabilities:{...as above},devices:[{id,platform,createdAt,lastSeenAt,revokedAt}]}
- device_register {token:string,platform:'android'|'ios',installationId:string,permission:'authorized'|'provisional'} => {device:{id,platform,createdAt,lastSeenAt,revokedAt}}
- device_revoke {deviceId:string} => {status:'revoked'}
- delivery_list {notificationId:string} => {deliveries:[{id,channel,status,attemptCount,updatedAt,errorCode,recipientLabel}]}; no tokens/phones/addresses/provider secrets.

## Security integration (parent)
Remove direct emergency SMS sends, atomically enqueue through DB emergency insert trigger. Keep third-failure/lockout/reset logic unchanged. Delay best-effort background processing at most ~12s so single-event location can be submitted; worker covers restarts/retries. Location submission only records once, never sends follow-up SMS. Permission must already be granted; do not request new OS permission during lockout.
invite_contact returns {contact,invitationUrl,delivery:{status:'queued',errorCode:'manual_share_required'}}; no automatic send before recipient consents. URL token in fragment (support legacy query). Owner shares invitation personally; never return verification code.
Public security actions: request_invitation_code {token,channel:'whatsapp'|'sms',consent:true} => {delivery:{status,errorCode}}; requires separate approved verification template or explicit SMS config. Recipient explicitly requests one-time code to stored contact phone (cannot supply phone override), bounded/rate limited, expiring.
accept_invitation {token,code,whatsappOptIn:boolean,smsOptIn:boolean} => existing status/message; code proves phone possession and opt-ins are recipient controlled. Reject revoked/expired/replayed invitations. New invitation acceptance SQL 013 will add corresponding overload. Owner security status contact adds whatsappOptIn:boolean,smsOptIn:boolean.

## Client UX (T3/T4)
Inbox in existing navigation, safe unread count, server history, read/unread/ack actions, pagination and independent failure state; NEVER fetch/render while locked or without setup/unlock. Clear on lock/sign-out and reject late responses (generation/epoch). Notification preferences/toggles and truthful capabilities separate from OS push permission/registration. No sensitive lock-screen badge or alert status. Recipient checkboxes default false; accepting contact need not opt into WhatsApp but UI clearly reports channel unavailable for that contact. Support SMS requires explicit consent/config; don't promise free-form WhatsApp will work.
React invite flow: show one-time manual-share link, recipient page requests code for chosen channel with explicit verification consent then accepts with independent WhatsApp emergency/SMS opt-ins (unchecked defaults). No recipient opt-in on behalf of user. Existing pathname/hash navigation must work with fragment token.
Flutter push: Firebase initialization optional/explicit client public config, disabled by default when absent, never break login if unconfigured. Android/iOS only; request OS permission by user action, register/rotate only authenticated+unlocked; revoke device before sign-out and when disabled. Do not log messages/tokens; background handler no private fetch. Notification tap opens inbox only after PIN gate; foreground notification generic. Prevent auto-init uploads until explicit user opt-in. Use installed docs/APIs and optional credentials placeholders, no build-tool upgrades. Parent writes deployment/setup docs after implementation; report exact config names needed.
