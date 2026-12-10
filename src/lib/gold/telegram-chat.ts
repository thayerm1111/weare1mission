/** Check Telegram membership with read-only calls. Store the stable numeric ID, never the handle or token. */
export async function verifyGoldChat(token: string | undefined, input: unknown, send: typeof fetch = fetch) {
  if (!token) throw new Error("Bot unavailable");
  if (typeof input !== "string" || !/^(-?[1-9]\d{0,19}|@[a-zA-Z][a-zA-Z0-9_]{4,31})$/.test(input))
    throw new Error("Invalid destination");
  async function read(method: string, args: Record<string,unknown>) {
    const response = await send("https://api.telegram.org/bot"+token+"/"+method, {
      method:"POST",redirect:"error",headers:{"Content-Type":"application/json"}, body:JSON.stringify(args),
      cache:"no-store",signal:AbortSignal.timeout(3500),
    });
    const json = await response.json();
    if (!response.ok || json.ok !== true || !json.result) throw new Error("Telegram unavailable");
    return json.result;
  }
  const [me,chat] = await Promise.all([read("getMe",{}),read("getChat",{chat_id:input})]);
  if (!Number.isSafeInteger(me.id) || !me.is_bot || !Number.isSafeInteger(chat.id) || !chat.id ||
    !["channel","supergroup","group","private"].includes(chat.type)) throw new Error("Unknown Telegram chat");
  if (chat.type !== "private") {
    const member = await read("getChatMember",{chat_id:chat.id,user_id:me.id});
    const allowed = chat.type === "channel" ? member.status === "administrator" && member.can_post_messages === true
      : member.status === "administrator" || (member.status === "member" && chat.permissions?.can_send_messages === true)
        || (member.status === "restricted" && member.is_member === true && member.can_send_messages === true);
    if (!allowed) throw new Error("No posting permission");
  }
  return {channel_id:String(chat.id),channel_title:String(chat.title || chat.first_name || "Telegram chat").slice(0,100),
    bot_id:me.id};
}
