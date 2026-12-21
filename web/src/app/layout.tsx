import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { getWeeks } from "@/lib/plan";
import { getNovelty } from "@/lib/settings";
import { today } from "@/lib/week";
import { SettingsMenu, StageNav, WeekMenu } from "./nav";
import "./globals.css";

export const metadata: Metadata = {
  title: "Limeaid",
  description: "Weekly dinner planning",
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const [weeks, novelty] = await Promise.all([getWeeks(), getNovelty()]);
  const thisWeek = today();

  return (
    <html lang="en">
      <body>
        <header className="navbar">
          <StageNav thisWeek={thisWeek} />
          <span className="nav-right">
            {!process.env.VERCEL && (
              <span className="local-preview">Local preview</span>
            )}
            <WeekMenu weeks={weeks} thisWeek={thisWeek} />
            <SettingsMenu novelty={novelty} />
          </span>
        </header>
        {children}
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
