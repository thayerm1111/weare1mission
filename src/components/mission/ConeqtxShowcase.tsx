"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { BookOpen, Check, CreditCard, Fingerprint, Layers3, PiggyBank, Radio, Signal, Wallet } from "lucide-react";
import "./coneqtx-showcase.css";

const TOUR = [
  {
    key: "tap", label: "Tap to Trade", icon: Fingerprint,
    title: "Follow the idea.\nMake the decision.",
    description: "Follow educators, review a setup, and decide whether to accept the trade parameters.",
    details: ["Choose an educator", "Review the setup", "Accept on your terms"],
    note: "Trades require your review and acceptance. Your trading decisions remain yours.",
    image: "tap-to-trade-wide.png", width: 1672, height: 941,
    alt: "Official ConeqtX product preview showing educator selection in Tap to Trade",
  },
  {
    key: "signals", label: "Trade Signals", icon: Signal,
    title: "Stay informed.\nTrade your way.",
    description: "Explore educational trade ideas and market alerts. Review the details and choose how they fit your own approach.",
    details: ["Market insights", "Trade ideas", "Your decisions"],
    note: "Product preview shown for illustration, not a current trade recommendation.",
    image: "trade.webp", width: 5000, height: 4219,
    alt: "Official ConeqtX phone preview showing trade details and an approval control",
  },
  {
    key: "app", label: "All-in-One App", icon: Layers3,
    title: "Your tools.\nAll connected.",
    description: "Bring live education, market insights, alerts and Academy learning together in the ConeqtX app.",
    details: ["Live sessions", "Alerts & tools", "Academy learning"],
    note: "Explore current features and membership availability on the official ConeqtX site.",
    image: "tap-to-trade-wide.png", width: 1672, height: 941,
    alt: "Official ConeqtX app preview with Home, Live, Tap to Trade, Alerts and Academy navigation",
  },
] as const;

type Props = { member?: boolean; referral?: string };

export function ConeqtxShowcase({ member = false, referral = "" }: Props) {
  const id = useId();
  const [selected, setSelected] = useState(0);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const query = referral ? "?" + new URLSearchParams({ ref: referral }).toString() : "";
  const overview = (member ? "/portal/one-mission" : "/one-mission") + query;
  const signup = "/signup" + query;
  const current = TOUR[selected];

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    if (event.key === "ArrowRight") next = (index + 1) % TOUR.length;
    else if (event.key === "ArrowLeft") next = (index + TOUR.length - 1) % TOUR.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TOUR.length - 1;
    else return;
    event.preventDefault();
    setSelected(next);
    tabs.current[next]?.focus();
  }

  return <div className="cq-showcase">
    <nav className="cq-breadcrumb" aria-label="Breadcrumb">
      <Link href={overview}>One Mission</Link><span aria-hidden="true">/</span><span aria-current="page">ConeqtX</span>
    </nav>

    <header className="cq-intro">
      <div>
        <p className="cq-eyebrow">CONEQT<span>X</span> · THE PLATFORM</p>
        <h1>Your next chapter.<br /><span>Connected.</span></h1>
      </div>
      <div className="cq-intro-copy">
        <p>Trading tools. Live education. Everyday money tools. A little more possibility, all in one place.</p>
        <div className="cq-actions">
          <a className="cq-button cq-button-primary" href="#cq-explore">Explore the platform</a>
          <Link className="cq-text-link" href={signup}>Join One Mission</Link>
        </div>
      </div>
    </header>

    <section className="cq-tour" id="cq-explore" aria-labelledby={id + "-tour-title"}>
      <h2 id={id + "-tour-title"} className="sr-only">Explore ConeqtX trading tools and the app</h2>
      <div className="cq-tabs" role="tablist" aria-label="Explore platform features">
        {TOUR.map((item, index) => {
          const Icon = item.icon;
          return <button key={item.key} ref={element => { tabs.current[index] = element; }} type="button"
            role="tab" id={id + "-tab-" + item.key} aria-selected={selected === index}
            aria-controls={id + "-panel-" + item.key} tabIndex={selected === index ? 0 : -1}
            onClick={() => setSelected(index)} onKeyDown={event => moveTab(event, index)}>
            <Icon size={18} strokeWidth={1.5} aria-hidden="true" /><span>{item.label}</span>
          </button>;
        })}
      </div>
      {TOUR.map((item, index) => <div key={item.key} id={id + "-panel-" + item.key} role="tabpanel"
        aria-labelledby={id + "-tab-" + item.key} hidden={selected !== index} tabIndex={0}
        className={"cq-tour-panel cq-tour-panel--" + item.key}>
        <div className="cq-tour-visual">
          <img src={"/images/coneqtx/" + item.image} width={item.width} height={item.height}
            alt={item.alt} loading={index === 0 ? "eager" : "lazy"} decoding="async" />
        </div>
        <div className="cq-tour-copy">
          <p className="cq-eyebrow">{item.label}</p>
          <h3>{item.title.split("\n").map((line, i) => <span key={line}>{i > 0 && <br />}{line}</span>)}</h3>
          <p>{item.description}</p>
          <ul>{item.details.map(detail => <li key={detail}><Check size={16} aria-hidden="true" />{detail}</li>)}</ul>
          <p className="cq-fine-print">{item.note}</p>
        </div>
        <span className="cq-image-caption">Official ConeqtX product preview</span>
      </div>)}
      <div className="cq-tour-footer"><p>{current.label} is part of the ConeqtX experience.</p><a href="https://coneqtx.com" target="_blank" rel="noopener noreferrer">View official details</a></div>
    </section>

    <section className="cq-learning cq-section" aria-labelledby={id + "-learn-title"}>
      <div className="cq-learning-visual">
        <img src="/images/coneqtx/live.webp" width={5000} height={4219} loading="lazy" decoding="async"
          alt="Official ConeqtX preview of live educators, a chart session and the mobile session schedule" />
        <span className="cq-image-caption">The live learning experience</span>
      </div>
      <div className="cq-learning-copy">
        <p className="cq-eyebrow">LEARN &amp; CONNECT</p>
        <h2 id={id + "-learn-title"}>Build your knowledge.<br /><span>Stay connected.</span></h2>
        <div className="cq-learning-feature">
          <Radio size={24} strokeWidth={1.4} aria-hidden="true" />
          <div><h3>Live Sessions</h3><p>Learn alongside market educators as they share insights, context and analysis.</p></div>
        </div>
        <div className="cq-learning-feature">
          <BookOpen size={24} strokeWidth={1.4} aria-hidden="true" />
          <div><h3>Full Academy</h3><p>From the foundations to deeper study. Explore videos and eBooks on personal finance, trading and investing.</p></div>
        </div>
      </div>
    </section>

    <section className="cq-wealth cq-section" aria-labelledby={id + "-wealth-title"}>
      <div>
        <p className="cq-eyebrow">EVERYDAY WEALTH TOOLS</p>
        <h2 id={id + "-wealth-title"}>Make room for<br /><span>what matters.</span></h2>
        <p className="cq-wealth-description">Support your financial habits beyond the markets with Money Flow tools and resources.</p>
      </div>
      <ul className="cq-money-list">
        <li><CreditCard size={25} strokeWidth={1.35} aria-hidden="true" /><div><h3>Understand your credit.</h3><p>Explore credit restoration resources.</p></div></li>
        <li><Wallet size={25} strokeWidth={1.35} aria-hidden="true" /><div><h3>Build a plan for debt.</h3><p>Find budgeting and debt reduction tools.</p></div></li>
        <li><PiggyBank size={25} strokeWidth={1.35} aria-hidden="true" /><div><h3>Focus on saving.</h3><p>Explore money habits, savings and cashback benefits.</p></div></li>
      </ul>
    </section>

    <section className="cq-travel cq-section" aria-labelledby={id + "-travel-title"}>
      <div className="cq-travel-hero">
        <img src="/images/coneqtx/ocean-getaway.jpg" width={1536} height={1024} loading="lazy" decoding="async"
          alt="ConeqtX travel promotional image of a terrace overlooking the ocean" />
        <div className="cq-travel-heading"><p className="cq-eyebrow">THE PRO LIFESTYLE</p>
          <h2 id={id + "-travel-title"}>A little more<br />out of life.</h2>
          <p>PRO getaways and resort benefits, plus a member travel portal.</p>
        </div>
      </div>
      <div className="cq-travel-benefits">
        <div><h3>Getaways for two.</h3><p>Explore the getaway destinations available with PRO.</p>
          <p className="cq-fine-print">Taxes and resort fees are not included. Membership and voucher terms apply.</p></div>
        <div><h3>A resort stay to work toward.</h3><p>Earn a 7-night resort certificate after 6 months of membership.</p>
          <p className="cq-fine-print">Activation fees apply. Review eligibility, redemption and current certificate terms.</p></div>
      </div>
      <div className="cq-travel-details"><span>Travel image is promotional; available properties and destinations vary.</span>
        <a href="https://coneqtx.com/#pricing" target="_blank" rel="noopener noreferrer">View PRO benefits &amp; terms</a></div>
    </section>

    <section className="cq-next cq-section" aria-labelledby={id + "-next-title"}>
      <p className="cq-eyebrow">YOUR NEXT STEP</p>
      <h2 id={id + "-next-title"}>Explore the platform.<br /><span>Join the movement.</span></h2>
      <p>Start with One Mission member onboarding, or explore current ConeqtX memberships.</p>
      <div className="cq-actions">
        <Link className="cq-button cq-button-primary" href={signup}>Complete member onboarding</Link>
        <a className="cq-button cq-button-secondary" href="https://coneqtx.com" target="_blank" rel="noopener noreferrer">View ConeqtX memberships</a>
      </div>
      <p className="cq-source-note">Product previews and benefit details from <a href="https://coneqtx.com" target="_blank" rel="noopener noreferrer">ConeqtX</a>. Current features, availability and membership terms are set by ConeqtX.</p>
    </section>
  </div>;
}
