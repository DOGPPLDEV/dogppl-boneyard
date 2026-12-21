import './globals.css';
import DenBar from '@/components/DenBar';

export const metadata = {
  title: 'The Boneyard — DOG PPL',
  description: 'DOG PPL · Concept Vault',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#F3F1EE',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head><link rel="stylesheet" href="https://den.dogppl.co/brand-fonts.css" /></head>
      <body>
        {children}
        <DenBar />
      </body>
    </html>
  );
}
