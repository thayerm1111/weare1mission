// One message policy for public, member and host chat. Account moderation
// is separate. A match here never adds a visitor to a block list.
const topics = [
  "government", "governments", "governmental", "goverment", "govt", "gov", "federal", "feds",
  "ftc", "federal trade commission", "sec", "securities and exchange commission",
  "securities exchange commission", "cftc", "commodity futures trading commission",
  "finra", "financial industry regulatory authority", "nfa", "national futures association",
  "cfpb", "consumer financial protection bureau", "fincen", "doj", "department of justice",
  "attorney general", "fbi", "irs", "state securities", "watchdog", "watchdogs",
  "fca", "financial conduct authority", "asic", "australian securities and investments commission",
  "cysec", "esma", "iiroc", "ciro", "fsa", "fsma", "fsca", "dfsa", "sebi", "mfsa",
  "financial services authority", "financial services commission", "securities commission",
  "regulate", "regulates", "regulated", "unregulated", "regulating", "deregulated",
  "regulatory", "regulator", "regulators", "regulation", "regulations", "deregulation",
  "unregulated broker", "unregulated brokers", "unregulated brokerage", "unregulated brokerages",
  "regulated broker", "regulated brokers", "regulated brokerage", "regulated brokerages",
  "not regulated", "non regulated", "self regulatory", "self regulation",
  "license", "licenses", "licensed", "licensing", "unlicensed", "licensure", "licensee", "licensees",
  "liscense", "lisence", "liscensed", "licence", "licences", "licenced", "licencing", "unlicenced", "unregistered", "compliance",
  "noncompliant", "noncompliance", "registered broker", "broker registration", "brokercheck",
  "law", "laws", "lawsuit", "lawsuits", "class action", "class actions", "litigation",
  "sue", "sued", "suing", "sues", "court", "courts", "courtroom", "court order",
  "subpoena", "subpoenas", "subpoenaed", "injunction", "cease and desist", "cease desist",
  "attorney", "attorneys", "lawyer", "lawyers", "legal", "illegal", "illegally", "unlawful",
  "enforcement", "investigate", "investigating", "investigated", "investigation", "investigations",
  "indicted", "indictment", "indictments", "settlement agreement", "legal action",
  "document", "documents", "documented", "documentation", "doc", "docs", "letter", "letters",
  "warning letter", "legal notice", "court filing", "court filings", "paperwork",
  "real money", "real cash", "real funds", "fake money", "fake cash", "fake funds",
  "fake", "fakes", "faked", "faker", "fakers", "faking", "phony", "bogus", "counterfeit",
  "scam", "scams", "scammed", "scamming", "scammer", "scammers", "scammy", "scam artist",
  "scam broker", "scam brokers", "scam company", "scam site", "scam alert", "scam trading", "scam brokerages", "scam artists", "scamers", "scamer",
  "skam", "skams", "fraud", "frauds", "fraudulent", "fraudsters", "fraudster", "defraud",
  "ponzi", "ponzis", "ponsi", "ponzy", "ponzi scheme", "ponzi schemes", "pyramid", "pyramids",
  "pyramid scheme", "pyramid schemes", "piramid", "pyrimid", "pyrmid", "pyramid scam", "mlm scam",
  "scheme", "schemes", "scam operation", "rug pull", "rug pulled", "rip off", "rip offs",
  "ripped off", "con man", "con artist", "crook", "crooks", "swindle", "swindler", "swindlers",
  "hoax", "sham", "grift", "grifter", "grifting", "liar", "liars", "dishonest", "deceptive",
  "cheaters", "thief", "thieves", "stealing money", "stole my money", "stolen money",
];

// Index only complete tokens and their possible continuations. This catches
// punctuation and spaces inside words without matching "SEC" in "seconds".
const terms = new Set<string>();
const prefixes = new Set<string>();
for (const phrase of topics) {
  const term = phrase.replace(/ /g, "");
  terms.add(term);
  for (let i = 1; i < term.length; i++) prefixes.add(term.slice(0, i));
}

function matches(value: string) {
  const tokens = value.match(/[\p{L}\p{N}]+/gu) ?? [];
  for (let start = 0; start < tokens.length; start++) {
    let term = "";
    for (let end = start; end < tokens.length; end++) {
      term += tokens[end];
      if (terms.has(term)) return true;
      if (!prefixes.has(term)) break;
    }
  }
  return false;
}

const substitutions: Record<string, string> = {
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s",
  "а": "a", "е": "e", "с": "c", "о": "o", "р": "p", "і": "i", "ѕ": "s", "к": "k",
  "ο": "o", "α": "a", "ε": "e", "τ": "t", "ϲ": "c",
};

export function restrictedChatText(value: string) {
  const folded = value.normalize("NFKD").toLowerCase().replace(/[\p{M}\p{Cf}]/gu, "");
  if (matches(folded)) return true;
  const alternate = folded.replace(/[013457@$аесоріѕкοαετϲ]/gu, c => substitutions[c]);
  if (alternate !== folded && matches(alternate)) return true;
  const shorter = alternate.replace(/([a-z])\1+/g, "$1");
  return shorter !== alternate && matches(shorter);
}

export const restrictedChatTopic = restrictedChatText;

// Include both sides of the selection, including pastes into existing phrases.
export function restrictedChatInsertion(
  field: { value: string; selectionStart: number | null; selectionEnd: number | null },
  text: string,
) {
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  return restrictedChatText(field.value.slice(0, start) + text + field.value.slice(end));
}
