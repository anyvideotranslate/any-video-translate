import { subtitleSampleKey } from '@workspace/api-client-react/subtitle-samples';
const SAMPLES: Record<string, number> = {
  en: require('../assets/subtitle-samples/en.png'), hi: require('../assets/subtitle-samples/hi.png'),
  ta: require('../assets/subtitle-samples/ta.png'), kn: require('../assets/subtitle-samples/kn.png'),
  bn: require('../assets/subtitle-samples/bn.png'), te: require('../assets/subtitle-samples/te.png'),
  ml: require('../assets/subtitle-samples/ml.png'), gu: require('../assets/subtitle-samples/gu.png'),
  pa: require('../assets/subtitle-samples/pa.png'), or: require('../assets/subtitle-samples/or.png'),
  ar: require('../assets/subtitle-samples/ar.png'), ur: require('../assets/subtitle-samples/ur.png'),
  he: require('../assets/subtitle-samples/he.png'), am: require('../assets/subtitle-samples/am.png'),
  zh: require('../assets/subtitle-samples/zh.png'), si: require('../assets/subtitle-samples/si.png'),
  my: require('../assets/subtitle-samples/my.png'), km: require('../assets/subtitle-samples/km.png'),
  lo: require('../assets/subtitle-samples/lo.png'), th: require('../assets/subtitle-samples/th.png'),
  bo: require('../assets/subtitle-samples/bo.png'), sat: require('../assets/subtitle-samples/sat.png'),
  mni: require('../assets/subtitle-samples/mni.png'), hy: require('../assets/subtitle-samples/hy.png'),
  ka: require('../assets/subtitle-samples/ka.png'),
};
export const subtitleSampleAsset = (language: string) => SAMPLES[subtitleSampleKey(language)];
