import InfoPage, { Mail } from "@/components/home/InfoPage";
import { Link } from "wouter";

export default function Terms() {
  return (
    <InfoPage
      title="Terms of use"
      intro="Any Video Translate, Stockholm, Sweden. By using the service you agree to these terms."
      sections={[
        { h: "The service", body: "Any Video Translate translates videos you upload into another language with a generated voice. Voice matching is automatic and can occasionally be wrong." },
        { h: "Your content", body: "Only upload videos you have the right to use. You remain responsible for the content you upload and share." },
        { h: "Minutes", body: <>Translation uses minutes from your account. See the <Link href="/refunds" style={{ color: "#24173A", fontWeight: 700 }}>Refund policy</Link> for how refunds and returned minutes work.</> },
        { h: "Questions", body: <>Contact <Mail />.</> },
      ]}
    />
  );
}
