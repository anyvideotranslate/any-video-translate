import SiteHeader from "@/components/home/SiteHeader";
import CallToAction from "@/components/home/CallToAction";
import SiteFooter from "@/components/home/SiteFooter";
import NoticeBar from "@/components/home/NoticeBar";
import HowIntro from "@/components/how/HowIntro";
import HowSteps from "@/components/how/HowSteps";
import HowListen from "@/components/how/HowListen";
import HowPrivacy from "@/components/how/HowPrivacy";

export default function HowItWorks() {
  return (
    <div className="avt-root">
      <SiteHeader />
      <main>
        <HowIntro />
        <HowSteps />
        <HowListen />
        <HowPrivacy />
        <CallToAction />
      </main>
      <SiteFooter />
      <NoticeBar />
    </div>
  );
}
