import type { Metadata } from 'next';
import { Alexandria, Manrope } from 'next/font/google';
import './globals.css';
import { Providers } from '@/components/common/Providers';
import { Header } from '@/components/layout/Header';
import { Footer } from '@/components/layout/Footer';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { TopAnnouncementBanner } from '@/components/layout/TopAnnouncementBanner';
import { PublicBrandingProvider } from '@/components/common/PublicBranding';
import { getPublicBranding } from '@/lib/publicBranding';
import { normalizeMediaUrl } from '@/lib/utils';
import { CentralZoEngine } from '@/components/mascot/CentralZoEngine';
import { ScrollToTopOnNavigate } from '@/components/common/ScrollToTopOnNavigate';

const alexandria = Alexandria({
  subsets: ['arabic', 'latin'],
  weight: ['300', '400', '500', '600', '700', '800', '900'],
  variable: '--font-alexandria',
  display: 'swap',
});

const manrope = Manrope({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600', '700', '800'],
  variable: '--font-manrope',
  display: 'swap',
});

export async function generateMetadata(): Promise<Metadata> {
  const initial = await getPublicBranding();
  const name = initial?.branding.logoText?.trim();
  const icon = normalizeMediaUrl(initial?.branding.faviconUrl || initial?.branding.logoUrl, initial?.version);
  const description = 'خدمات تنظيف العناية بالسيارات والمنازل المتخصصة';
  const title = name ? `${name} — ${description}` : description;
  return {
    title: name ? { default: title, template: `%s | ${name}` } : title,
    description: 'احجز أفضل خدمات تنظيف وتلميع السيارات والعناية بالمنزل بالبخار والتعقيم. خبراء مدربون، دقة في المواعيد، وأسعار شفافة في مصر.',
    keywords: ['كلينزو', 'غسيل سيارات متنقل', 'ديتيلينج سيارات', 'تنظيف منازل بالبخار', 'تعقيم منازل', 'غسيل كنب بالبخار', 'Cleanzo car wash', 'home cleaning egypt'],
    authors: [{ name: 'Cleanzo Team' }],
    openGraph: {
      title,
      description: 'خدمات تنظيف متنقلة للعناية بالسيارات والمنازل.',
      url: 'https://cleanzo.app',
      siteName: name,
      locale: 'ar_EG',
      type: 'website',
    },
    ...(icon ? { icons: { icon, shortcut: icon, apple: icon } } : {}),
  };
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const initialBranding = await getPublicBranding();
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning className={`${alexandria.variable} ${manrope.variable} overflow-x-hidden max-w-full`}>
      <body suppressHydrationWarning className="font-sans antialiased min-h-screen flex flex-col overflow-x-hidden max-w-full w-full bg-[#EAF8FC] dark:bg-[#041728] text-[#162631] dark:text-[#F6F8FA] selection:bg-[#0866C6] selection:text-white">
        <PublicBrandingProvider initial={initialBranding}>
          <Providers>
            <ScrollToTopOnNavigate />
            <TopAnnouncementBanner />
            <Header />
            <main className="flex-1 flex flex-col pb-28 lg:pb-0">{children}</main>
            <Footer />
            <MobileBottomNav />
            <CentralZoEngine />
          </Providers>
        </PublicBrandingProvider>
      </body>
    </html>
  );
}
