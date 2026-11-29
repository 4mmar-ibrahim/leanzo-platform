import HomePageClient from '@/components/home/HomePageClient';
import type { CMSContentData } from '@/types';

async function getPublishedHomeHero() {
  try {
    const backend = (process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:5000').replace(/\/+$/, '');
    const response = await fetch(`${backend}/api/content`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return null;
    const { data }: { data?: CMSContentData } = await response.json();
    if (data?.status !== 'published' || !data.hero) return null;
    const section = data.sections?.find(item => [item.key, item.id].some(key =>
      ['hero', 'herosection'].includes((key || '').toLowerCase().replace(/[-_\s]/g, ''))
    ));
    return { hero: data.hero, visible: section?.visible !== false };
  } catch {
    return null;
  }
}

export default async function HomePage() {
  return <HomePageClient publishedHero={await getPublishedHomeHero()} />;
}
