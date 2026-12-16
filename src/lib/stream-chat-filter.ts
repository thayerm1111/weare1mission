// Match the live stream_chat_restricted predicate before a draft reaches the send API.
const gap = String.raw`[^\p{L}\p{N}]`;
const broker = "broker(?:s|ages?)?";
const unregulated = `(?:un${gap}*|not${gap}+)regulated`;
const terms = [
  `f${gap}*t${gap}*c`,
  `federal${gap}+trade${gap}+commission`,
  `s${gap}*c${gap}*a${gap}*m(?:s|med|ming|mers?|my)?`,
  `${unregulated}${gap}*${broker}`,
  `${broker}${gap}+(?:(?:is|are)${gap}+)?${unregulated}`,
];
const restricted = new RegExp(`(?:^|${gap})(?:${terms.join("|")})(?:$|${gap})`, "u");

export function restrictedChatText(value: string) {
  const folded = value.normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .normalize("NFKD").toLowerCase()
    .replace(/[\u00ad\u0300-\u036f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/gu, "");
  return restricted.test(folded);
}

// Include both sides of the selection. A single keystroke can complete a phrase mid-draft.
export function restrictedChatInsertion(
  field: { value: string; selectionStart: number | null; selectionEnd: number | null },
  text: string,
) {
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  return restrictedChatText(field.value.slice(0, start) + text + field.value.slice(end));
}
