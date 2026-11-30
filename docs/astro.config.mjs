import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  site: 'https://iamovi.github.io',
  base: '/busterxd',
  build: { format: 'file' },
  integrations: [
    starlight({
      title: 'busterxd',
      description: 'Publish a folder of static files to Cloudflare Pages, GitHub Pages, or Netlify in one command.',
      logo: { src: './src/assets/logo.svg', alt: 'busterxd' },
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/iamovi/busterxd' }],
      editLink: { baseUrl: 'https://github.com/iamovi/busterxd/edit/main/docs/' },
      customCss: ['./src/styles/custom.css'],
      disable404Route: true,
      expressiveCode: {
        themes: ['github-dark'],
        styleOverrides: { borderRadius: '0', codeFontSize: '13px', uiFontSize: '10.5px' },
      },
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      sidebar: [
        { label: 'Overview', items: [{ label: 'Introduction', slug: '' }] },
        { label: 'Get started', items: ['getting-started', 'install'] },
        { label: 'Providers', items: ['cloudflare-pages', 'github-pages', 'netlify'] },
        { label: 'Reference', items: ['commands', 'configuration'] },
        { label: 'Understand', items: ['how-it-works', 'limits'] },
        { label: 'Help', items: ['faq', 'troubleshooting'] },
      ],
      head: [
        { tag: 'link', attrs: { rel: 'icon', href: '/busterxd/favicon.svg', type: 'image/svg+xml' } },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#0b0d11' } },
      ],
    }),
  ],
});
