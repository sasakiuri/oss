// SPDX-License-Identifier: MIT
import shared from '@sasakiuri/lighthouse-config';

const config = {
  ...shared,
  pages: { home: '/', manual: '/getting-started/' },
};

export default config;
