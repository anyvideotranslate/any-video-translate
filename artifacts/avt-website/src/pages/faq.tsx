import InfoPage, { Mail } from "@/components/home/InfoPage";
import { Link } from "wouter";

export default function FAQ() {
  return (
    <InfoPage
      title="Frequently asked questions"
      intro="Short, honest answers about how Any Video Translate works today."
      sections={[
        { h: "What does Any Video Translate do?", body: "You upload a video, pick a language, and get it back spoken in a voice that sounds real. Each speaker’s voice is matched automatically." },
        { h: "How are minutes used?", body: "Translation uses minutes based on the length of your video. If a translation fails, the minutes are returned to your account automatically." },
        { h: "Can I buy minutes on the website yet?", body: "Not yet. Web payments are not connected at the moment. Check the Pricing page for the latest." },
        { h: "Is the voice always right?", body: "Voices are matched automatically. It is right most of the time, but it can occasionally pick the wrong voice." },
        { h: "Can I get a refund?", body: <>Yes, in the cases described in our <Link href="/refunds" style={{ color: "#24173A", fontWeight: 700 }}>Refund policy</Link>.</> },
        { h: "How do I reach you?", body: <>Email us at <Mail />.</> },
      ]}
    />
  );
}
