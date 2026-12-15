import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';

// Screens load through several chained queries; the 1 s default fails on a busy machine.
configure({ asyncUtilTimeout: 5000 });
