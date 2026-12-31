const tata='https://ev.tatamotors.com/content/dam/tml/ev/products/nexon/year-2024/ev/promoting-vc/brochure/nexon-ev-mr-and-45-brochure.pdf';
const hyundai='https://www.hyundai.com/in/en/find-a-car/creta-electric/specification';
const mahindra='https://www.mahindra.com/news-room/press-release/en/mahindra-to-commence-deliveries-of-be-6-and-xev-9e-pack-two-from-end-july';
const byd='https://www.bydautoindia.com/car-dealer/electric-car-price';

export const evCatalogue={
  'Tata Nexon EV MR': {pack:30,connector:'CCS2',source:tata},
  'Tata Nexon EV 45': {pack:45,connector:'CCS2',source:tata},
  'Hyundai Creta Electric 42': {pack:42,ratedRange:420,source:hyundai},
  'Hyundai Creta Electric Long Range': {pack:51.4,ratedRange:510,source:hyundai},
  'Mahindra BE 6 Pack Two 59': {pack:59,source:mahindra},
  'Mahindra BE 6 Pack Two 79': {pack:79,source:mahindra},
  'BYD Atto 3 Superior': {pack:60.48,ratedRange:521,source:byd},
};
