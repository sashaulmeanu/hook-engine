"use client";

import { useParams } from "next/navigation";
import { ReportView } from "@/components/press/ReportView";

export default function SongPage() {
  const params = useParams<{ id: string }>();
  return <ReportView id={decodeURIComponent(params.id)} mode="song" />;
}
