import { Benchmarks } from "@/components/Benchmarks";
import { Budget } from "@/components/Budget";
import { Compare } from "@/components/Compare";
import { Demo } from "@/components/Demo";
import { Features } from "@/components/Features";
import { Closing, Flow } from "@/components/Flow";
import { LiveFeed } from "@/components/LiveFeed";
import { Hero } from "@/components/Hero";
import { Networks } from "@/components/Networks";
import { Questions } from "@/components/Questions";
import { Reveal } from "@/components/Reveal";
import { Roadmap } from "@/components/Roadmap";
import { Services } from "@/components/Services";
import { TryIt } from "@/components/TryIt";

/** The order is the story: the problem, three things to try, why it is hard, how it works, what works today, the detail, then what comes next. */
export default function Home() {
  return (
    <>
      <Hero />
      <TryIt />
      <Budget />
      <Flow />
      <Networks />
      <Demo />
      <div className="section"><LiveFeed rows={6} more /></div>
      <Services />
      <Benchmarks />
      <Compare />
      <Features />
      <Roadmap />
      <Questions />
      <Closing />
      <Reveal />
    </>
  );
}
