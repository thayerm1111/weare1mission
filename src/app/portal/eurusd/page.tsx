import { getProfile } from "@/lib/auth";
import { OWNER_ID } from "@/lib/sports/gate";
import { notFound } from "next/navigation";
import PaperDesk from "./PaperDesk";

export const dynamic="force-dynamic";
export const metadata={title:"EUR/USD · Paper trading"};
export default async function Page(){
  const profile = await getProfile();
  if (!profile || profile.id !== OWNER_ID) notFound();
  return <PaperDesk/>;
}
