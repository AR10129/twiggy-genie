import type { Metadata } from "next";
import { GroupPage } from "@/components/GroupPage";

export const metadata: Metadata = {
  title: "Group order: Twiggy Genie",
  description: "Add your food to a shared order. Everyone's diet and allergies are checked separately.",
  robots: { index: false },
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <GroupPage id={(await params).id} />;
}
