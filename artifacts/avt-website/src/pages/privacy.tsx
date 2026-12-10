import InfoPage, { Mail } from "@/components/home/InfoPage";

const List = ({ items }: { items: string[] }) => (
  <ul style={{ margin: "8px 0 0", paddingLeft: 22, display: "flex", flexDirection: "column", gap: 8 }}>
    {items.map((i) => <li key={i}>{i}</li>)}
  </ul>
);

export default function Privacy() {
  return (
    <InfoPage
      title="Privacy policy"
      intro="Last updated 9 October 2026. This page explains in plain English what data Any Video Translate handles, why, who helps us process it, how long we keep it and what rights you have."
      sections={[
        { h: "Who is responsible (the controller)", body: <>The data controller is Praveen Kumar Sreedharan, operating as FloqOS, which runs Any Video Translate from Stockholm, Sweden. Contact: <Mail />.</> },
        { h: "What we collect, why, and our legal basis", body: <>
          <List items={[
            "Account email and sign-in data: to create your account, keep you signed in and keep your minutes balance. Legal basis: performing our contract with you.",
            "Uploaded videos and audio: to transcribe, translate and dub them as you ask. Legal basis: performing our contract with you.",
            "Transcripts and translations: produced from your upload to create the dubbed video and any subtitles. Legal basis: performing our contract with you.",
            "Usage data (jobs started, languages chosen, minutes used, errors): to run the service, prevent abuse and fix problems. Legal basis: our legitimate interest in a secure, working service.",
            "Ratings you give: to compare voice quality per language and improve the service. Legal basis: our legitimate interest.",
            "Purchases (what you bought, when, and the payment reference from our payment provider): to add minutes, give support and keep accounting records. Legal basis: contract and legal obligation. We do not see or store full card numbers.",
          ]} /></> },
        { h: "Who processes data for us", body: <>
          We use these services as processors. Some are outside the EU or EEA and rely on standard safeguards such as the EU Standard Contractual Clauses.
          <List items={[
            "Google Cloud, including Gemini: speech, translation and voice generation.",
            "OpenAI: speech and language processing.",
            "Sarvam: speech and voices for Indian languages.",
            "Deepgram: speech-to-text.",
            "Groq: language processing.",
            "Spitch: speech and voices for African languages.",
            "Replit: hosting and file storage.",
            "Clerk: account sign-in.",
            "RevenueCat: purchase handling in the Android app.",
            "Resend: sending emails.",
            "Netlify: hosting of the public website pages.",
            "Paddle: planned for web payments later. It is not processing any payments today.",
          ]} /></> },
        { h: "How long we keep data", body: <>
          <List items={[
            "Videos, audio, transcripts, translations and subtitles are deleted 24 hours after your result is ready, or immediately when you choose Delete now.",
            "Failed and cancelled jobs are cleaned up automatically.",
            "Account data (email, sign-in data, minutes balance, purchase records and ratings) is kept until you delete your account. Records we must keep by law, such as accounting records, are kept for the legally required period.",
          ]} /></> },
        { h: "What we do not do", body: "We do not sell your data. We do not use your videos for advertising or to train AI models." },
        { h: "Your rights", body: <>Under the GDPR you can ask to access your data, correct it, delete it, object to our use of it, restrict it, or receive a copy. Email <Mail /> and we will answer within one month. You can also delete your account in the app. If you are unhappy, you can complain to the Swedish Authority for Privacy Protection (IMY, imy.se) or your local data protection authority.</> },
        { h: "Children", body: "Any Video Translate is not for children under 13. We do not knowingly collect data from them. If you think a child has signed up, tell us and we will delete the account." },
        { h: "Cookies", body: "We use cookies that keep you signed in and the site working." },
        { h: "Changes and contact", body: <>If this policy changes we will update the date above. Questions: <Mail />.</> },
      ]}
    />
  );
}
