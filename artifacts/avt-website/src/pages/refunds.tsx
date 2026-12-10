import InfoPage, { Mail } from "@/components/home/InfoPage";

export default function Refunds() {
  return (
    <InfoPage
      title="Refund policy"
      intro="Simple rules for minutes you buy."
      sections={[
        { h: "Used minutes", body: "Minutes that have been used are non-refundable." },
        { h: "Unused minutes", body: <>Unused purchased minutes are refundable on request within 14 days of purchase. Email <Mail /> to ask.</> },
        { h: "Failed translations", body: "If a translation fails, the minutes are always returned to your account automatically." },
      ]}
    />
  );
}
