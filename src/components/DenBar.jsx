import Script from 'next/script';

// Shared DOG PPL top bar (tabs for every app), served by the Den.
const DEN = process.env.NEXT_PUBLIC_DEN_URL || 'https://den.dogppl.co';

export default function DenBar() {
  return <Script src={`${DEN}/topbar.js`} strategy="afterInteractive" />;
}
