/** City centroids used for default addresses and for the eval users. */
export interface CityInfo {
  name: string;
  lat: number;
  lng: number;
  address: string;
}

export const CITIES: Record<string, CityInfo> = {
  bengaluru: { name: 'Bengaluru', lat: 12.9716, lng: 77.5946, address: '14, MG Road, Bengaluru 560001' },
  mumbai: { name: 'Mumbai', lat: 19.076, lng: 72.8777, address: '22, Linking Road, Bandra West, Mumbai 400050' },
  delhi: { name: 'Delhi', lat: 28.6139, lng: 77.209, address: 'B-12, Connaught Place, New Delhi 110001' },
  hyderabad: { name: 'Hyderabad', lat: 17.385, lng: 78.4867, address: '8-2-120, Banjara Hills, Hyderabad 500034' },
  chennai: { name: 'Chennai', lat: 13.0827, lng: 80.2707, address: '45, Anna Salai, Chennai 600002' },
  pune: { name: 'Pune', lat: 18.5204, lng: 73.8567, address: '7, FC Road, Shivajinagar, Pune 411005' },
};

export function cityInfo(city: string): CityInfo {
  const key = city.trim().toLowerCase();
  return CITIES[key] ?? { name: city, lat: 12.9716, lng: 77.5946, address: `${city}` };
}

export const CITY_NAMES = Object.values(CITIES).map((city) => city.name);
