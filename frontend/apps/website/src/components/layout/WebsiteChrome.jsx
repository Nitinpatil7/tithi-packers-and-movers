'use client';

import Navbar from '@/components/layout/Navbar';
import Footer from '@/components/layout/Footer';
import SiteStructuredData from '@/components/layout/SiteStructuredData';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

export default function WebsiteChrome({ children }) {
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  const routePathname = mounted ? pathname : '';

  useEffect(() => setMounted(true), []);

  const isBookingPage = routePathname.startsWith('/book/');
  const isFeedbackPage = routePathname === '/feedback' || routePathname.startsWith('/feedback/');

  return (
    <>
      <SiteStructuredData />
      <Navbar minimal={isFeedbackPage} />
      <div className="public-theme flex-1 w-full">
        {children}
      </div>
      {!isBookingPage && !isFeedbackPage && <Footer />}
    </>
  );
}
