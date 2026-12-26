// SPDX-License-Identifier: Apache-2.0
import shared from '@sasakiuri/lighthouse-config';

const config = {
  ...shared,
  pages: { home: '/', manual: '/getting-started/' },
};

export default config;
