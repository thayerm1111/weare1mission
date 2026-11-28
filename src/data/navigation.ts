/**
 * NAVIGATION  —  edit the top navigation + primary button here.
 * `href` values that start with "/" are internal pages.
 *
 * STRUCTURE:
 *  - Public site (logged out): Home, Start Here, Events, Shop.
 *  - Member back office (behind login, at /portal/*): Training, Schedule,
 *    Resources, Leadership, Trading, Team Updates. Edit those in PortalNav.tsx.
 */
export interface NavItem {
  label: string;
  href: string;
}

// Public, logged-out top navigation.
// NOTE: "Start Here" is member onboarding — it now lives in the portal sidebar
// (see PortalNav.tsx), not the public top nav.
export const mainNav: NavItem[] = [
  { label: "Platform", href: "/#platform" },
  { label: "OM", href: "/#om" },
  { label: "Stream", href: "/stream" },
  { label: "Results", href: "/#proof" },
  { label: "Community", href: "/#community" },
  { label: "About", href: "/start-here" },
];

// Prominent primary button in the header. Sends new people to sign up (create
// an account) so they can request access and be approved into the back office.
export const primaryCta: NavItem = {
  label: "Get Access",
  href: "/signup",
};

// Grouped links used by the footer.
export const footerNav = {
  quickLinks: [
    { label: "Home", href: "/" },
    { label: "Stream", href: "/stream" },
    { label: "Start Here", href: "/start-here" },
    { label: "1M Experiences", href: "/experiences" },
    { label: "The Collection", href: "/collection" },
    { label: "Contact", href: "/contact" },
  ] as NavItem[],
  // Member back-office links (require login — they redirect to /login if signed out).
  trainingLinks: [
    { label: "Member Log In", href: "/login" },
    { label: "Affiliate Training", href: "/portal/training" },
    { label: "Schedule & Live Sessions", href: "/portal/schedule" },
    { label: "Resources", href: "/portal/resources" },
    { label: "Leadership", href: "/portal/leadership" },
  ] as NavItem[],
  communityLinks: [
    { label: "Member Portal", href: "/portal" },
    { label: "Contact / Mentor", href: "/contact" },
    { label: "1M Experiences", href: "/experiences" },
    { label: "The Collection", href: "/collection" },
  ] as NavItem[],
  legalLinks: [
    { label: "Privacy Policy", href: "/legal#privacy-policy" },
    { label: "Terms of Use", href: "/legal#terms-of-use" },
    { label: "Risk Disclosure", href: "/legal#trading-risk-disclosure" },
    { label: "Earnings Disclaimer", href: "/legal#earnings-disclaimer" },
    { label: "All Disclosures", href: "/legal" },
  ] as NavItem[],
};
