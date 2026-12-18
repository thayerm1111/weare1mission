import { createAdminClient } from "@/lib/supabase/admin";
import { fresh, step, valid, VERSION, type Bar, type Book } from "./engine";

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;
const TABLE = "eurusd_paper_book";
export async function read(db: Admin) {
  const {data,error} = await db.from(TABLE).select("revision, snapshot, checked_at").eq("symbol","EURUSD").single();
  if (error || !data) throw Error("paper_book_unavailable");
  const book: Book = Object.keys(data.snapshot).length ? data.snapshot : fresh();
  if (book.version !== VERSION) throw Error("paper_version_mismatch");
  return {book, revision:Number(data.revision), checkedAt:String(data.checked_at)};
}
export async function save(db: Admin, book: Book, revision: number){
  const {data,error} = await db.from(TABLE).update({snapshot:book,revision:revision+1,checked_at:new Date().toISOString()})
    .eq("symbol","EURUSD").eq("revision",revision).select("revision");
  if(error) throw Error("save_failed");
  return data?.length===1;
}

export async function scan(db: Admin) {
  const {book,revision} = await read(db);
  const now = Math.floor(Date.now()/1000);
  const {data,error} = await db.from("cashtrap_candles").select("t,o,h,l,c")
    .eq("symbol","EURUSD").eq("source","TwelveData")
    .lte("t",new Date((now-300)*1000).toISOString()).order("t",{ascending:false}).limit(300);
  if(error || !data?.length) throw Error("feed_unavailable");
  const rows: Bar[] = data.reverse().map((x):Bar=>[Date.parse(x.t)/1000,+x.o,+x.h,+x.l,+x.c]);
  if(!rows.every(valid)) throw Error("feed_invalid");
  for(let i=book.last ? 0 : rows.length-1;i<rows.length;i++){
    if(rows[i][0] > book.last) step(book,rows.slice(Math.max(0,i-96),i+1),now);
  }
  if (!await save(db,book,revision)) return {status:"concurrent_change"};
  return {status:now-book.last>=600?"feed_delayed":"checked", last:book.last};
}
