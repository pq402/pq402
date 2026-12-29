import type { Metadata } from "next";
import { OldAnchors } from "@/components/OldAnchors";
import { NetworkAtBuild } from "@/components/site/ByNetwork";
import { CapabilitiesBand } from "@/components/site/CapabilitiesBand";
import { FaqBand } from "@/components/site/FaqBand";
import { FinalBand } from "@/components/site/FinalBand";
import { HeroBand } from "@/components/site/HeroBand";
import { HubBand } from "@/components/site/HubBand";
import { ProductBand } from "@/components/site/ProductBand";
import { SecurityBand } from "@/components/site/SecurityBand";
import { StepsBand } from "@/components/site/StepsBand";
import { TiersBand } from "@/components/site/TiersBand";
import { WhyBand } from "@/components/site/WhyBand";
import { home } from "@/content/home-copy";
import { TEST_NETWORK_DUE_TO_END } from "@/lib/test-network-rules";

export const metadata: Metadata = { title: home.meta.title, description: home.meta.description };

/** Read once, when the page is built. In the browser, the server's own answer replaces it. */
const ENDED = Date.now() >= TEST_NETWORK_DUE_TO_END;

/** Eleven bands with the footer. The grounds alternate, so every edge between two bands is sharp. */
export default function Home() {
  return (
    <NetworkAtBuild ended={ENDED}>
      <HeroBand />
      <WhyBand />
      <StepsBand />
      <ProductBand />
      <CapabilitiesBand />
      <HubBand />
      <SecurityBand />
      <TiersBand />
      <FaqBand />
      <FinalBand />
      <OldAnchors />
    </NetworkAtBuild>
  );
}
