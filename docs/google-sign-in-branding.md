# Google sign-in branding: live check and owner setup

## What the live website currently shows

An anonymous browser followed **Continue with Google** from the production website at https://anyvideotranslate.com/sign-in. Google's account-entry screen displayed:

> Sign in — to continue to Replit

It also displayed Replit's logo and linked to Replit's privacy policy and terms. The website's own Clerk sign-in panel correctly said **Continue to Any Video Translate**.

This was a read-only observation. No account details were entered, consent accepted, verification email requested, or Google/Clerk settings changed. The screen after selecting an account was not inspected.

The visible result is consistent with the currently used shared Google OAuth application. Changing a website label or Clerk application name alone does not change the identity of that Google application.

## Can production use your own Google credentials?

**Yes.** Replit's managed Clerk setup supports custom production Google OAuth credentials directly through **Users & Auth**. Access to an advanced Clerk dashboard is a separate feature; it is not the documented route required for this setup.

Keep the existing production Clerk instance, users, keys, Android callback and account balances. Do not create a replacement Clerk tenant. The current Android feedback-fix APK remains connected to development/test authentication; this report does not authorize changing it.

## Exact steps for the owner, when ready

These are instructions only. Nothing below has been applied.

1. In the Replit Project Editor, open **Users & Auth → Configure → SSO providers → Production**. Click the edit icon beside **Google**, then choose **Custom credentials**. Keep the panel open. Copy the exact callback URLs and JavaScript origins that the panel supplies; do not infer them from the website URL.

2. Open [Google Cloud Console](https://console.cloud.google.com/), and select or create a project owned by you for Any Video Translate. Open **Google Auth Platform**. If prompted, complete **Get started** with your project/contact details.

3. Open **Branding**. Set the app name to **Any Video Translate**, choose a monitored user-support email and developer contact, and upload the real app logo. Google's guidance specifies a square 120 × 120 px logo, no larger than 1 MB.

4. Set the application homepage to `https://anyvideotranslate.com`, the privacy-policy URL to `https://anyvideotranslate.com/privacy`, and the terms URL to `https://anyvideotranslate.com/terms`. These policy pages were reachable during this check. Add `anyvideotranslate.com` under **Authorized domains**, verify ownership using Google's requested process, and add any other registrable domain explicitly required by the setup panel. Do not add unrelated domains.

5. Under **Audience**, choose **External** for public customers. A project left in **Testing** is not a public production setup. Follow Google's production and branding verification requirements when you are ready to enable the branded connection. Publishing the Google OAuth configuration is separate from publishing the Replit app.

6. Under **Data Access**, use only the basic sign-in scopes required for this connection: `openid`, email and profile. Do not add Drive, Gmail or other sensitive permissions for ordinary Google sign-in.

7. Under **Clients → Create client**, choose **Web application**, even though the mobile app also signs in through Clerk. Name it descriptively, such as **Any Video Translate — production sign-in**.

8. Under **Authorized JavaScript origins**, add the exact origins supplied by the Replit setup panel. The production website uses `https://anyvideotranslate.com`; include `https://www.anyvideotranslate.com` if it will be used as a sign-in origin. Under **Authorized redirect URIs**, paste the panel's exact HTTPS Google callback. The Android app's custom-scheme return URL is **not** the Google web-client redirect URI.

9. Copy the new **Client ID** and **Client secret** directly into the production Google custom-credentials fields in **Users & Auth**, then save when you are ready to make this production authentication change. Do not post the secret in chat, commit it, or put it in an APK.

10. Complete Google's requested domain/branding verification and publish the approved brand. Creating a client or changing the Audience setting alone does not prove the name/logo have been approved and published. Test in a fresh private browser: website → Continue with Google → check the app name, logo and policy links → sign in with an existing account. Confirm the same account and balance remain.

Google controls the final screen and verification process. Do not promise the branding is fixed until the live flow actually displays the approved name/logo. If “email branding” means emailed verification messages rather than Google's email-entry screen, that is a separate Clerk email configuration and was not inspected here.

## Official references

- [Replit: sign-in providers and custom Google credentials](https://docs.replit.com/features/auth-and-identity/sign-in-providers)
- [Replit: managed Clerk Auth](https://docs.replit.com/features/auth-and-identity/clerk-auth)
- [Clerk: Google social connection setup](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/google)
- [Google: OAuth branding](https://support.google.com/cloud/answer/15549049?hl=en)
