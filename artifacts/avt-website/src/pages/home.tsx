import SiteHeader from "@/components/home/SiteHeader";
import SiteFooter from "@/components/home/SiteFooter";
import NoticeBar from "@/components/home/NoticeBar";
import { HomeHero, HomeVoices, HomeSteps } from "@/components/home-v2/HomeV2";

export default function Home() {
  return (
    <div className="avt-root hv2">
      <SiteHeader />
      <main>
        <HomeHero />
        <HomeVoices />
        <HomeSteps />
      </main>
      <SiteFooter genderNote variant="home" />
      <NoticeBar />
    </div>
  );
}
