import { Benchmarks } from "@/components/Benchmarks";
import { Budget } from "@/components/Budget";
import { Compare } from "@/components/Compare";
import { Demo } from "@/components/Demo";
import { Features } from "@/components/Features";
import { Closing, Flow } from "@/components/Flow";
import { Hero } from "@/components/home/Hero";
import { Showcase } from "@/components/home/Showcase";
import { LiveFeed } from "@/components/LiveFeed";
import { Networks } from "@/components/Networks";
import { Questions } from "@/components/Questions";
import { Reveal } from "@/components/Reveal";
import { Roadmap } from "@/components/Roadmap";
import { Services } from "@/components/Services";

/** The homepage before the product-first redesign, kept to compare. No route shows it. The order: what you can sell with it, a payment you can run, how to add it, how it works, the proof, then what comes next. */
export function HomeLegacy() {
  return (
    <>
      <Hero />
      <Showcase />
      <Demo />
      <div className="section"><LiveFeed rows={6} more /></div>
      <Services />
      <Flow />
      <Budget />
      <Networks />
      <Benchmarks />
      <Features />
      <Compare />
      <Roadmap />
      <Questions />
      <Closing />
      <Reveal />
    </>
  );
}
