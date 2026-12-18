'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, ArrowRight, Building2, CheckCircle2, Clock, Crosshair, Layers, Loader2, Map as MapIcon, MapPin, Truck, Users, X } from 'lucide-react';
import { cn } from '@utils/utils';
import { useBookingStore } from '@tithi/store/bookingStore';
import { getDistanceKM } from '@tithi/utils/pricing';
import Spinner from '@tithi/ui/Spinner';
import BookingActionBar from './BookingActionBar';

const configuredMapsKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
const hasUsableMapsKey = Boolean(configuredMapsKey && !configuredMapsKey.includes('PLACEHOLDER'));
const debugMaps = process.env.NEXT_PUBLIC_DEBUG_MAPS === 'true';
const GOOGLE_MAPS_SCRIPT_ID = 'tithi-google-maps-sdk';
const GOOGLE_MAPS_READY_EVENT = 'tithi:google-maps-ready';
const GOOGLE_MAPS_ERROR_EVENT = 'tithi:google-maps-error';

const SURAT_CENTER = { lat: 21.1702, lng: 72.8311 };
const SURAT_SERVICE_RADIUS_KM = 50;
const SURAT_RADIUS_LAT_DELTA = SURAT_SERVICE_RADIUS_KM / 111;
const SURAT_RADIUS_LNG_DELTA = SURAT_SERVICE_RADIUS_KM / (111 * Math.cos((SURAT_CENTER.lat * Math.PI) / 180));
const needsSurat = (serviceType, role) => serviceType === 'local' || serviceType === 'labour' || role === 'pickup';
const GEOLOCATION_OPTIONS = { enableHighAccuracy: true, timeout: 18000, maximumAge: 0 };
const GEOLOCATION_TARGET_ACCURACY_METERS = 80;
const GEOLOCATION_WATCH_TIMEOUT_MS = 9000;

function debugMapLog(message, meta) {
  if (debugMaps) console.info(message, meta);
}

function reportMapIssue(message, meta) {
  if (debugMaps) console.error(message, meta);
}

function dispatchMapsEvent(name) {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(name));
}

function markMapsError(error) {
  window.__tithiGoogleMapsError = error;
  dispatchMapsEvent(GOOGLE_MAPS_ERROR_EVENT);
}

function isGoogleMapsAuthErrorText(text = '') {
  return /can't load google maps correctly|do you own this website/i.test(text);
}

function detectGoogleMapsAuthError(root) {
  if (typeof window === 'undefined') return false;
  const searchRoot = root || document;
  const errorNode = searchRoot.querySelector?.('.gm-err-container, .gm-err-title, .gm-err-message');
  const errorText = errorNode?.textContent || searchRoot.textContent || '';
  if (!errorNode && !isGoogleMapsAuthErrorText(errorText)) return false;
  markMapsError(new Error('Google Maps authentication failed.'));
  return true;
}

function hasGoogleMapsReady() {
  if (window.__tithiGoogleMapsError) return false;
  const maps = window.google?.maps;
  return Boolean(maps?.importLibrary);
}

function loadGoogleMapsLibraries(requirePlaces = false) {
  const maps = window.google?.maps;
  if (!maps?.importLibrary) return Promise.reject(new Error('Google Maps library importer is unavailable.'));
  const libraries = [maps.importLibrary('maps'), maps.importLibrary('geocoding')];
  if (requirePlaces) libraries.push(maps.importLibrary('places'));
  return Promise.all(libraries);
}

function installGoogleMapsAuthHandler() {
  const previousAuthFailure = window.gm_authFailure;
  if (window.__tithiGoogleMapsAuthHandlerInstalled) return;
  window.__tithiGoogleMapsAuthHandlerInstalled = true;
  window.gm_authFailure = () => {
    previousAuthFailure?.();
    markMapsError(new Error('Google Maps authentication failed.'));
  };
}

function ensureGoogleMapsLoaded({ requirePlaces = false, timeoutMs = 25000 } = {}) {
  if (!hasUsableMapsKey) return Promise.reject(new Error('Google Maps key is not configured.'));
  if (typeof window === 'undefined') return Promise.reject(new Error('Google Maps can only load in the browser.'));
  if (window.__tithiGoogleMapsError) return Promise.reject(window.__tithiGoogleMapsError);
  if (hasGoogleMapsReady()) return loadGoogleMapsLibraries(requirePlaces);

  installGoogleMapsAuthHandler();

  const script = document.getElementById(GOOGLE_MAPS_SCRIPT_ID)
    || document.querySelector('script[src*="maps.googleapis.com/maps/api/js"]');
  if (!script) return Promise.reject(new Error('Google Maps script is not present in the app layout.'));

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let timer = null;

    const cleanup = () => {
      window.removeEventListener(GOOGLE_MAPS_READY_EVENT, check);
      window.removeEventListener(GOOGLE_MAPS_ERROR_EVENT, fail);
      script.removeEventListener('load', check);
      script.removeEventListener('error', fail);
      if (timer) window.clearInterval(timer);
    };

    const fail = () => {
      cleanup();
      reject(window.__tithiGoogleMapsError || new Error('Google Maps failed to load.'));
    };

    function check() {
      if (hasGoogleMapsReady()) {
        cleanup();
        dispatchMapsEvent(GOOGLE_MAPS_READY_EVENT);
        loadGoogleMapsLibraries(requirePlaces).then(resolve).catch(reject);
        return;
      }
      if (window.__tithiGoogleMapsError) {
        fail();
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        window.__tithiGoogleMapsError = new Error('Google Maps timed out while loading.');
        fail();
      }
    }

    window.addEventListener(GOOGLE_MAPS_READY_EVENT, check);
    window.addEventListener(GOOGLE_MAPS_ERROR_EVENT, fail);
    script.addEventListener('load', check);
    script.addEventListener('error', fail);
    timer = window.setInterval(check, 150);
    check();
  });
}

const toLatLngLiteral = (location) => {
  if (!location) return null;
  if (typeof location.lat === 'function') return { lat: location.lat(), lng: location.lng() };
  return { lat: Number(location.lat), lng: Number(location.lng) };
};

function getAddressComponent(place, type) {
  return place.address_components?.find((component) => component.types.includes(type))?.long_name || '';
}

function getAddressComponentShort(place, type) {
  return place.address_components?.find((component) => component.types.includes(type))?.short_name || '';
}

function extractAddressMeta(place, fallbackAddress = '') {
  const city = getAddressComponent(place, 'locality')
    || getAddressComponent(place, 'postal_town')
    || getAddressComponent(place, 'administrative_area_level_3')
    || getAddressComponent(place, 'administrative_area_level_2')
    || (/surat/i.test(fallbackAddress) ? 'Surat' : '');
  const state = getAddressComponent(place, 'administrative_area_level_1')
    || (/gujarat/i.test(fallbackAddress) || /surat/i.test(fallbackAddress) ? 'Gujarat' : '');
  const pincode = getAddressComponentShort(place, 'postal_code')
    || getAddressComponent(place, 'postal_code')
    || fallbackAddress.match(/\b\d{6}\b/)?.[0]
    || (/surat/i.test(fallbackAddress) ? '395001' : '');
  return { city, state, pincode };
}

function isCoordinateAddress(value = '') {
  const text = String(value || '').trim();
  if (!text) return false;
  const coordinatePair = text.match(/[-+]?\d{1,3}(?:\.\d+)?\s*[, ]\s*[-+]?\d{1,3}(?:\.\d+)?/);
  if (!coordinatePair) return false;
  const plainCoordinate = /^[-+]?\d{1,3}(?:\.\d+)?\s*[, ]\s*[-+]?\d{1,3}(?:\.\d+)?$/.test(text);
  return plainCoordinate || text.replace(coordinatePair[0], '').trim().length < 6;
}

function cleanReadableAddress(value = '') {
  const text = stripPlusCodePrefix(value);
  return isReadableAddress(text) ? text : '';
}

function stripPlusCodePrefix(value = '') {
  return String(value || '')
    .replace(/^\s*[A-Z0-9]{2,}\+[A-Z0-9]{2,}\s*,?\s*/i, '')
    .trim();
}

function isReadableAddress(value = '') {
  const text = stripPlusCodePrefix(value);
  if (text.length < 8 || isCoordinateAddress(text)) return false;
  if (/^[A-Z0-9+]{4,}\s*[A-Z0-9+]*$/i.test(text)) return false;
  return /[a-z]/i.test(text);
}

function composeAddressFromComponents(place = {}) {
  const component = (type) => getAddressComponent(place, type);
  const premise = [
    component('premise'),
    component('subpremise'),
    component('establishment'),
  ].filter(Boolean);
  const street = [
    component('street_number'),
    component('route'),
  ].filter(Boolean).join(' ');
  const area = [
    component('neighborhood'),
    component('sublocality_level_2'),
    component('sublocality_level_1'),
    component('sublocality'),
  ].filter(Boolean);
  const city = component('locality')
    || component('postal_town')
    || component('administrative_area_level_3')
    || component('administrative_area_level_2');
  const state = component('administrative_area_level_1');
  const pincode = getAddressComponentShort(place, 'postal_code') || component('postal_code');
  const country = component('country');

  return [...premise, street, ...area, city, state, pincode, country]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .filter((part, index, parts) => parts.findIndex((item) => item.toLowerCase() === part.toLowerCase()) === index)
    .join(', ');
}

function readableAddressFromPlace(place = {}) {
  if (!place) return '';
  if ((place.types || []).includes('plus_code')) return '';
  const formatted = cleanReadableAddress(stripPlusCodePrefix(place.formatted_address));
  if (formatted) return formatted;
  const composed = cleanReadableAddress(composeAddressFromComponents(place));
  if (composed) return composed;
  return '';
}

function placeRank(place) {
  const types = place?.types || [];
  if (types.includes('street_address') || types.includes('premise') || types.includes('subpremise')) return 1;
  if (types.includes('route') || types.includes('establishment')) return 2;
  if (types.includes('neighborhood') || types.includes('sublocality') || types.includes('sublocality_level_1')) return 3;
  if (types.includes('locality') || types.includes('postal_code')) return 4;
  if (types.includes('plus_code')) return 9;
  return 5;
}

function distanceMeters(left, right) {
  if (!left || !right) return Number.POSITIVE_INFINITY;
  const lat1 = Number(left.lat);
  const lng1 = Number(left.lng);
  const lat2 = Number(right.lat);
  const lng2 = Number(right.lng);
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return Number.POSITIVE_INFINITY;
  const toRad = (value) => (value * Math.PI) / 180;
  const earthRadius = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function distanceFromSuratKm(location) {
  const latLng = toLatLngLiteral(location);
  if (!latLng || !Number.isFinite(latLng.lat) || !Number.isFinite(latLng.lng)) return null;
  return Math.round((distanceMeters(SURAT_CENTER, latLng) / 1000) * 10) / 10;
}

function isWithinSuratServiceRadius(location) {
  const distanceKm = distanceFromSuratKm(location);
  return distanceKm !== null && distanceKm <= SURAT_SERVICE_RADIUS_KM;
}

function suratRadiusMessage(serviceType, role) {
  if (serviceType === 'intercity') return 'Pickup must be in the Surat service area.';
  if (serviceType === 'local') return role === 'drop'
    ? 'This drop location looks outside the local shifting area. Switch to Intercity Shifting for this drop location.'
    : 'Local shifting pickup must be in the Surat service area.';
  return 'Pickup must be in the Surat service area.';
}

function chooseReadablePlace(results = [], origin = null) {
  return [...results]
    .filter((place) => readableAddressFromPlace(place))
    .sort((a, b) => {
      const locationA = toLatLngLiteral(a.geometry?.location);
      const locationB = toLatLngLiteral(b.geometry?.location);
      const distanceA = origin ? distanceMeters(origin, locationA) : 0;
      const distanceB = origin ? distanceMeters(origin, locationB) : 0;
      const rankDelta = placeRank(a) - placeRank(b);
      if (Math.abs(distanceA - distanceB) > 75) return distanceA - distanceB;
      return rankDelta;
    })[0] || null;
}

function getFreshCurrentPosition(onSuccess, onError) {
  if (!navigator.geolocation) {
    onError?.();
    return () => {};
  }
  let settled = false;
  let bestPosition = null;
  let watchId = null;
  let timeoutId = null;

  const finish = (position, error) => {
    if (settled) return;
    settled = true;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    if (timeoutId) window.clearTimeout(timeoutId);
    if (position) onSuccess(position);
    else onError?.(error);
  };

  const considerPosition = (position) => {
    const accuracy = Number(position?.coords?.accuracy || Number.POSITIVE_INFINITY);
    const bestAccuracy = Number(bestPosition?.coords?.accuracy || Number.POSITIVE_INFINITY);
    if (!bestPosition || accuracy < bestAccuracy) bestPosition = position;
    if (accuracy <= GEOLOCATION_TARGET_ACCURACY_METERS) finish(position);
  };

  navigator.geolocation.getCurrentPosition(considerPosition, (error) => finish(bestPosition, error), GEOLOCATION_OPTIONS);
  watchId = navigator.geolocation.watchPosition(considerPosition, (error) => finish(bestPosition, error), GEOLOCATION_OPTIONS);
  timeoutId = window.setTimeout(() => finish(bestPosition), GEOLOCATION_WATCH_TIMEOUT_MS);

  return () => {
    settled = true;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    if (timeoutId) window.clearTimeout(timeoutId);
  };
}

function visibleAddress(value = {}) {
  const address = cleanReadableAddress(value?.address);
  if (address) return address;
  const mapAddress = cleanReadableAddress(value?.mapAddress);
  if (mapAddress) return mapAddress;
  return '';
}

function normalizeLocationPayload({ address, lat, lng, floor, liftAvailable, place, manual = false, mapPicked = false }) {
  const cleanAddress = cleanReadableAddress(address);
  const meta = place ? extractAddressMeta(place, cleanAddress) : {
    city: /surat/i.test(cleanAddress) ? 'Surat' : '',
    state: /gujarat/i.test(cleanAddress) || /surat/i.test(cleanAddress) ? 'Gujarat' : '',
    pincode: cleanAddress.match(/\b\d{6}\b/)?.[0] || (/surat/i.test(cleanAddress) ? '395001' : ''),
  };
  return {
    address: cleanAddress,
    city: meta.city || 'Unknown',
    state: meta.state || 'India',
    pincode: meta.pincode || '000000',
    floor,
    liftAvailable,
    mapAddress: cleanAddress,
    lat: lat ?? null,
    lng: lng ?? null,
    manual,
    mapPicked,
  };
}

function validatePlace(place, serviceType, role) {
  if (!place?.geometry?.location || !place.formatted_address) {
    return 'Please select a complete address from Google Maps suggestions.';
  }

  const countryCode = place.address_components
    ?.find((component) => component.types.includes('country'))
    ?.short_name;
  if (countryCode !== 'IN') return 'Please select a location within India.';

  if (needsSurat(serviceType, role)) {
    const lat = place.geometry.location.lat();
    const lng = place.geometry.location.lng();
    const isLocalDrop = serviceType === 'local' && role === 'drop';

    if (!isWithinSuratServiceRadius({ lat, lng }) && !isLocalDrop) {
      return suratRadiusMessage(serviceType, role);
    }
  }

  return '';
}

function validateLatLng(location, serviceType, role) {
  const latLng = toLatLngLiteral(location);
  if (!latLng || !Number.isFinite(latLng.lat) || !Number.isFinite(latLng.lng)) return 'Please choose a valid map location.';
  if (needsSurat(serviceType, role)) {
    const isLocalDrop = serviceType === 'local' && role === 'drop';
    if (!isWithinSuratServiceRadius(latLng) && !isLocalDrop) {
      return suratRadiusMessage(serviceType, role);
    }
  }
  return '';
}

function validateManualAddress(address, serviceType, role) {
  const cleanAddress = address.trim();
  if (cleanAddress.length < 8) return 'Please enter a complete address.';
  if (needsSurat(serviceType, role) && !/\bsurat\b/i.test(cleanAddress)) {
    return serviceType === 'local'
      ? 'Local shifting supports Surat pickup and drop. Please choose the address from Google Maps to confirm service availability.'
      : 'Pickup address must be in Surat. Please choose the address from Google Maps to confirm service availability.';
  }
  return '';
}

function MapPickerModal({ open, title, role, serviceType, initialValue, onClose, onPick }) {
  const mapRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const mapsLibraryRef = useRef(null);
  const geocodingLibraryRef = useRef(null);
  const geocodeRequestRef = useRef(0);
  const reverseGeocodeRef = useRef(null);
  const openSnapshotRef = useRef({ latLng: null, address: '' });
  const wasOpenRef = useRef(false);
  const idleGeocodeTimerRef = useRef(null);
  const [mounted, setMounted] = useState(false);
  const initialValueLat = initialValue?.lat;
  const initialValueLng = initialValue?.lng;
  const initialValueAddress = initialValue?.address;
  const initialValueMapAddress = initialValue?.mapAddress;
  const initialLatLng = useMemo(() => {
    if (initialValueLat === undefined || initialValueLng === undefined) return null;
    return toLatLngLiteral({ lat: initialValueLat, lng: initialValueLng });
  }, [initialValueLat, initialValueLng]);
  const initialReadableAddress = useMemo(
    () => visibleAddress({ address: initialValueAddress, mapAddress: initialValueMapAddress }),
    [initialValueAddress, initialValueMapAddress]
  );
  const [selected, setSelected] = useState(initialLatLng || SURAT_CENTER);
  const [address, setAddress] = useState(initialReadableAddress);
  const [placeForAddress, setPlaceForAddress] = useState(null);
  const [error, setError] = useState('');
  const [loadingAddress, setLoadingAddress] = useState(false);
  const [locating, setLocating] = useState(false);
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const latLng = initialLatLng || SURAT_CENTER;
      const readable = initialReadableAddress;
      openSnapshotRef.current = { latLng, address: readable };
      setSelected(latLng);
      setAddress(readable);
      setPlaceForAddress(null);
      setError('');
      setLoadingAddress(false);
      setLocating(false);
      setMapReady(false);
    }
    wasOpenRef.current = open;
  }, [initialLatLng, initialReadableAddress, open]);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    let cancelAutoLocate = null;
    let resizeObserver = null;
    const snapshot = openSnapshotRef.current;
    const startLatLng = snapshot.latLng || SURAT_CENTER;
    const startAddress = snapshot.address || '';

    const reverseGeocode = (latLng) => {
      const requestId = geocodeRequestRef.current + 1;
      geocodeRequestRef.current = requestId;
      setAddress('');
      setPlaceForAddress(null);
      const validation = validateLatLng(latLng, serviceType, role);
      if (validation) {
        setLoadingAddress(false);
        setError(validation);
        return;
      }
      setError('');
      if (!geocodingLibraryRef.current?.Geocoder) {
        reportMapIssue('[MapPicker] Geocoder unavailable. Check that Maps JavaScript API loaded with the geocoding library available.', { latLng });
        setLoadingAddress(false);
        setError('Google Maps geocoder is not available yet. Please try again.');
        return;
      }
      setLoadingAddress(true);
      const geocoder = new geocodingLibraryRef.current.Geocoder();
      geocoder.geocode({ location: latLng, region: 'IN', language: 'en' }, (results, status) => {
        if (cancelled || requestId !== geocodeRequestRef.current) return;
        const readablePlace = status === 'OK' ? chooseReadablePlace(results, latLng) : null;
        const readable = readableAddressFromPlace(readablePlace);
        debugMapLog('[MapPicker] reverse geocode result', {
          status,
          latLng,
          rawResultCount: results?.length || 0,
          firstFormattedAddress: results?.[0]?.formatted_address || '',
          address: readable,
        });
        if (status !== 'OK') {
          console.error('[MapPicker] Reverse geocoding failed:', status, { latLng });
          reportMapIssue('[MapPicker] Reverse geocode failed. Check Geocoding API, billing, quota, and key restrictions.', { status, latLng });
        }
        if (readablePlace && readable) {
          setLoadingAddress(false);
          setAddress(readable);
          setPlaceForAddress({ ...readablePlace, formatted_address: readable });
        } else {
          setLoadingAddress(false);
          setAddress('');
          setPlaceForAddress(null);
          setError(status === 'OK'
            ? 'Could not find a readable address for this point. Please choose a nearby road/building or search the address.'
            : 'Google could not find an address here. Check that the Geocoding API is enabled, or search the address.');
        }
      });
    };
    reverseGeocodeRef.current = reverseGeocode;

    const centerFromTypedArea = (map) => {
      const typedAddress = String(startAddress).trim();
      if (!typedAddress || snapshot.latLng || !geocodingLibraryRef.current?.Geocoder) return;
      const geocoder = new geocodingLibraryRef.current.Geocoder();
      geocoder.geocode({ address: typedAddress, componentRestrictions: { country: 'IN' } }, (results, status) => {
        if (cancelled) return;
        if (status !== 'OK' || !results?.[0]) {
          console.error('[MapPicker] Typed-address geocoding failed:', status, { address: typedAddress });
          reportMapIssue('[MapPicker] Initial typed-address geocode failed. Check Geocoding API, billing, quota, and key restrictions.', { status, address: typedAddress });
          return;
        }
        const readablePlace = chooseReadablePlace(results);
        if (!readablePlace) return;
        const location = readablePlace.geometry.location;
        const latLng = toLatLngLiteral(location);
        const readable = readableAddressFromPlace(readablePlace);
        if (!latLng || !readable) return;
        setSelected(latLng);
        setAddress(readable);
        setPlaceForAddress(readablePlace);
        map.setCenter(latLng);
        map.setZoom(needsSurat(serviceType, role) ? 15 : 12);
      });
    };

    const initialise = () => {
      if (cancelled || mapInstanceRef.current || !mapRef.current) return;
      if (!mapsLibraryRef.current?.Map) {
        reportMapIssue('[MapPicker] Maps JavaScript API is unavailable after loader completion.', {});
        setError('Google Maps is not available. Please check the Maps API key, billing, or allowed website domain.');
        return;
      }

      const map = new mapsLibraryRef.current.Map(mapRef.current, {
        center: startLatLng,
        zoom: needsSurat(serviceType, role) ? 14 : 7,
        mapTypeId: 'roadmap',
        streetViewControl: false,
        fullscreenControl: false,
        mapTypeControl: true,
        zoomControl: false,
        gestureHandling: 'greedy',
        mapTypeControlOptions: {
          mapTypeIds: ['roadmap', 'satellite', 'terrain'],
        },
        restriction: needsSurat(serviceType, role) && !(serviceType === 'local' && role === 'drop')
          ? {
            latLngBounds: {
              north: SURAT_CENTER.lat + SURAT_RADIUS_LAT_DELTA,
              south: SURAT_CENTER.lat - SURAT_RADIUS_LAT_DELTA,
              east: SURAT_CENTER.lng + SURAT_RADIUS_LNG_DELTA,
              west: SURAT_CENTER.lng - SURAT_RADIUS_LNG_DELTA,
            },
            strictBounds: false,
          }
          : undefined,
      });
      const updateSelectionFromCenter = () => {
        setMapReady(true);
        const latLng = toLatLngLiteral(map.getCenter());
        if (!latLng) return;
        debugMapLog('[MapPicker] selected center coordinates', latLng);
        setSelected(latLng);
        if (idleGeocodeTimerRef.current) window.clearTimeout(idleGeocodeTimerRef.current);
        idleGeocodeTimerRef.current = window.setTimeout(() => {
          if (!cancelled) reverseGeocode(latLng);
        }, 180);
      };

      map.addListener('idle', updateSelectionFromCenter);
      map.addListener('click', (event) => {
        if (!event.latLng) return;
        map.panTo(event.latLng);
      });
      mapInstanceRef.current = map;
      resizeObserver = new ResizeObserver(() => {
        window.google?.maps?.event?.trigger(map, 'resize');
        map.setCenter(map.getCenter() || startLatLng);
      });
      resizeObserver.observe(mapRef.current);
      window.setTimeout(() => {
        window.google?.maps?.event?.trigger(map, 'resize');
        map.setCenter(startLatLng);
      }, 0);
      window.setTimeout(() => {
        if (cancelled || !mapRef.current) return;
        if (detectGoogleMapsAuthError(mapRef.current)) {
          setMapReady(false);
          setAddress('');
          setPlaceForAddress(null);
          setError('Google Maps is not available. Please check the Maps API key, billing, or allowed website domain.');
        }
      }, 1200);
      reverseGeocode(startLatLng);
      centerFromTypedArea(map);
      if (!snapshot.latLng && !startAddress && navigator.geolocation) {
        setLocating(true);
        cancelAutoLocate = getFreshCurrentPosition(
          ({ coords }) => {
            if (cancelled) return;
            setLocating(false);
            const currentCenter = { lat: coords.latitude, lng: coords.longitude };
            const validation = validateLatLng(currentCenter, serviceType, role);
            if (validation) {
              setError(validation);
              return;
            }
            map.setCenter(currentCenter);
            map.setZoom(16);
            setSelected(currentCenter);
            reverseGeocode(currentCenter);
          },
          () => {
            if (cancelled) return;
            setLocating(false);
          },
        );
      }
    };

    ensureGoogleMapsLoaded({ timeoutMs: 30000 })
      .then(([maps, geocoding]) => {
        if (cancelled) return;
        mapsLibraryRef.current = maps;
        geocodingLibraryRef.current = geocoding;
        initialise();
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('[MapPicker] Maps libraries failed to load:', error);
        reportMapIssue('[MapPicker] Maps JavaScript API did not become ready.', { error: error.message });
        setError('Google Maps is not available. Please check the Maps API key, billing, or allowed website domain.');
      });

    return () => {
      cancelled = true;
      geocodeRequestRef.current += 1;
      reverseGeocodeRef.current = null;
      mapsLibraryRef.current = null;
      geocodingLibraryRef.current = null;
      if (idleGeocodeTimerRef.current) window.clearTimeout(idleGeocodeTimerRef.current);
      cancelAutoLocate?.();
      resizeObserver?.disconnect();
      if (mapInstanceRef.current) window.google?.maps?.event?.clearInstanceListeners(mapInstanceRef.current);
      mapInstanceRef.current = null;
    };
  }, [open, role, serviceType]);

  if (!open || !mounted) return null;

  const confirm = () => {
    const readable = cleanReadableAddress(address);
    const validation = validateLatLng(selected, serviceType, role);
    if (validation) {
      setError(validation);
      return;
    }
    if (!readable || !placeForAddress) {
      setError('Please wait for the readable map address, or choose a nearby road/building.');
      return;
    }
    debugMapLog('[MapPicker] use this location', { address: readable, lat: selected.lat, lng: selected.lng });
    onPick({ address: readable, lat: selected.lat, lng: selected.lng, place: placeForAddress });
  };
  const readableAddress = cleanReadableAddress(address);
  const adjustZoom = (delta) => {
    const map = mapInstanceRef.current;
    if (!map) return;
    map.setZoom(Math.max(3, Math.min(21, Number(map.getZoom() || 12) + delta)));
  };
  const useCurrentLocation = () => {
    if (!navigator.geolocation) {
      setError('Browser location is not available. Please pan the map manually.');
      return;
    }
    setLocating(true);
    getFreshCurrentPosition(
      ({ coords }) => {
        setLocating(false);
        const nextCenter = { lat: coords.latitude, lng: coords.longitude };
        const validation = validateLatLng(nextCenter, serviceType, role);
        if (validation) {
          setError(validation);
          return;
        }
        mapInstanceRef.current?.setCenter(nextCenter);
        mapInstanceRef.current?.setZoom(16);
        setSelected(nextCenter);
        reverseGeocodeRef.current?.(nextCenter);
      },
      () => {
        setLocating(false);
        setError('Location permission was denied. Please pan the map manually.');
      },
    );
  };

  return createPortal(
    <div className="booking-map-picker-modal fixed inset-0 z-[2147483647] flex items-stretch justify-center overflow-y-auto bg-slate-950/70 p-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] backdrop-blur-sm sm:items-center sm:p-4">
      <div className="booking-map-picker-shell flex max-h-[calc(100svh-1rem)] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-bg-border bg-bg-white shadow-2xl sm:max-h-[calc(100svh-2rem)]">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-bg-border p-4 sm:p-5">
          <div>
            <h3 className="text-base font-black text-text-primary">{title || 'Choose location from map'}</h3>
            <p className="mt-1 text-xs font-semibold text-text-secondary">Pan the map until the fixed pin is on the exact location, then confirm it.</p>
          </div>
          <button type="button" onClick={onClose} className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-bg-border text-text-secondary">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="relative min-h-[260px] flex-1 bg-bg-section">
          <div ref={mapRef} className={cn('absolute inset-0 transition-opacity duration-200', mapReady ? 'opacity-100' : 'opacity-0')} />
          {!mapReady && (
            <div className="absolute inset-0 z-10 grid place-items-center bg-bg-section">
              <Spinner size="md" />
            </div>
          )}
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <MapPin className="h-11 w-11 -translate-y-1/2 fill-red-500 text-red-600 drop-shadow-[0_2px_4px_rgba(0,0,0,.25)]" />
            <span className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-950/25 blur-[2px]" />
          </div>
          <div className="absolute right-3 top-3 flex flex-col overflow-hidden rounded-2xl border border-bg-border bg-white shadow-lg">
            <button type="button" onClick={() => adjustZoom(1)} className="grid h-11 w-11 place-items-center border-b border-bg-border text-xl font-black text-text-primary">+</button>
            <button type="button" onClick={() => adjustZoom(-1)} className="grid h-11 w-11 place-items-center text-xl font-black text-text-primary">-</button>
          </div>
          <button type="button" onClick={useCurrentLocation} disabled={locating} className="absolute bottom-5 left-3 inline-flex min-h-11 items-center gap-2 rounded-2xl border border-primary/20 bg-white px-4 py-2 text-xs font-black text-primary shadow-lg disabled:opacity-60">
            {locating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Crosshair className="h-4 w-4" />}
            Use my current location
          </button>
        </div>
        <div className="booking-map-picker-footer shrink-0 overflow-y-auto border-t border-bg-border px-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-4 sm:p-5">
          <div className="relative">
            <input
              readOnly
              value={readableAddress}
              aria-busy={loadingAddress}
              aria-label="Selected map address"
              title={readableAddress || 'Pan the map to place the pin'}
              placeholder="Pan the map to place the pin"
              className="booking-map-address-field h-12 w-full min-w-0 overflow-x-auto overflow-y-hidden whitespace-nowrap rounded-2xl border border-bg-border bg-bg-section px-3 pr-12 text-sm font-semibold text-text-secondary outline-none"
            />
            {loadingAddress && <Loader2 className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-primary" />}
          </div>
          {error && (
            <p role="alert" className="mt-2 flex items-center gap-1 text-xs font-bold text-red-600">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 truncate">{error}</span>
            </p>
          )}
          <div className="mt-2">
            <button type="button" onClick={confirm} disabled={!selected || !Number.isFinite(selected.lat) || !Number.isFinite(selected.lng) || !readableAddress || !placeForAddress || loadingAddress} className="w-full rounded-xl bg-primary px-5 py-3 text-sm font-black text-white shadow-sky disabled:cursor-not-allowed disabled:opacity-50">Confirm this location</button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

function PlacesAddressBlock({ title, icon, role, serviceType, value, onChange, onError, clearError, optional = false, onIntercityHandoff }) {
  const inputRef = useRef(null);
  const placesApiRef = useRef(null);
  const mapsApiRef = useRef(null);
  const coreApiRef = useRef(null);
  const geocodingApiRef = useRef(null);
  const mountedRef = useRef(false);
  const cancelLocationRef = useRef(null);
  const sessionTokenRef = useRef(null);
  const suggestionTimerRef = useRef(null);
  const suggestionRequestRef = useRef(0);
  const selectedRef = useRef(Boolean(visibleAddress(value) && value?.lat && value?.lng));
  const [inputVal, setInputVal] = useState(visibleAddress(value));
  const [floor, setFloor] = useState(value?.floor ?? 0);
  const [liftAvailable, setLiftAvailable] = useState(value?.liftAvailable || false);
  const [validationMsg, setValidationMsg] = useState('');
  const [isSelected, setIsSelected] = useState(Boolean(visibleAddress(value) && value?.lat && value?.lng));
  const [mapsState, setMapsState] = useState(hasUsableMapsKey ? 'loading' : 'error');
  const [locating, setLocating] = useState(false);
  const [hasBlurred, setHasBlurred] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionError, setSuggestionError] = useState('');
  const autoLocationAskedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelLocationRef.current?.();
    };
  }, []);

  useEffect(() => {
    const readable = visibleAddress(value);
    if (readable && readable !== inputVal) {
      setInputVal(readable);
      setIsSelected(Boolean(value?.lat && value?.lng));
      selectedRef.current = Boolean(value?.lat && value?.lng);
      return;
    }
    if (!readable && isCoordinateAddress(inputVal)) {
      setInputVal('');
      setIsSelected(false);
      selectedRef.current = false;
      onChange(null);
    }
  // Keep the visible field human-readable when saved draft data changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value?.address, value?.mapAddress, value?.lat, value?.lng]);

  const setInvalid = (message) => {
    if (optional && !inputVal.trim()) {
      setValidationMsg('');
      clearError?.(role);
      return;
    }
    selectedRef.current = false;
    setValidationMsg(message);
    setIsSelected(false);
    onError?.(role, message);
  };

  const acceptPlace = (place) => {
    const error = validatePlace(place, serviceType, role);
    if (error) {
      setInvalid(error);
      return;
    }

    const address = visibleAddress({ address: place.formatted_address });
    if (!address) {
      setInvalid('Google returned coordinates instead of a readable address. Please search the address manually.');
      return;
    }
    const lat = place.geometry.location.lat();
    const lng = place.geometry.location.lng();
    const nextLocation = normalizeLocationPayload({ address, lat, lng, floor, liftAvailable, place });
    setInputVal(address);
    setSuggestions([]);
    setSuggestionError('');
    setValidationMsg('');
    setIsSelected(true);
    selectedRef.current = true;
    setHasBlurred(false);
    clearError?.(role);
    onChange(nextLocation);
  };

  const selectSuggestion = async (suggestion) => {
    const prediction = suggestion?.placePrediction;
    if (!prediction) return;
    setSuggestions([]);
    setSuggestionsLoading(true);
    setSuggestionError('');
    try {
      const place = prediction.toPlace();
      await place.fetchFields({ fields: ['formattedAddress', 'location', 'addressComponents'] });
      const adaptedPlace = {
        formatted_address: place.formattedAddress || '',
        geometry: { location: place.location },
        address_components: (place.addressComponents || []).map((component) => ({
          long_name: component.longText || '',
          short_name: component.shortText || '',
          types: component.types || [],
        })),
        types: [],
      };
      acceptPlace(adaptedPlace);
      sessionTokenRef.current = placesApiRef.current?.AutocompleteSessionToken
        ? new placesApiRef.current.AutocompleteSessionToken()
        : null;
    } catch (error) {
      console.error('[PlacesAddressBlock] Place details request failed:', error);
      setMapsState('error');
      setSuggestionError('Could not load that address. Please enter it manually or use the map.');
    } finally {
      setSuggestionsLoading(false);
    }
  };

  const acceptMapLocation = ({ address, lat, lng, place }) => {
    const readable = visibleAddress({ address });
    if (!readable) {
      setInvalid('Please choose a readable address, not latitude/longitude.');
      return;
    }
    const nextLocation = normalizeLocationPayload({ address: readable, lat, lng, floor, liftAvailable, place, mapPicked: true });
    setInputVal(readable);
    setValidationMsg('');
    setIsSelected(true);
    selectedRef.current = true;
    setHasBlurred(false);
    clearError?.(role);
    debugMapLog('[MapPicker] input updated from map', { role, address: readable, lat, lng });
    onChange(nextLocation);
    setMapOpen(false);
  };

  useEffect(() => {
    if (!hasUsableMapsKey) {
      setMapsState('error');
      return undefined;
    }
    let cancelled = false;

    const initialise = async () => {
      if (cancelled || !inputRef.current) return;
      try {
        const [maps, core, geocoding, places] = await Promise.all([
          window.google.maps.importLibrary('maps'),
          window.google.maps.importLibrary('core'),
          window.google.maps.importLibrary('geocoding'),
          window.google.maps.importLibrary('places'),
        ]);
        if (cancelled) return;
        mapsApiRef.current = maps;
        coreApiRef.current = core;
        geocodingApiRef.current = geocoding;
        placesApiRef.current = places;
        sessionTokenRef.current = new places.AutocompleteSessionToken();
        setMapsState('ready');
      } catch (error) {
        if (cancelled) return;
        console.error('[PlacesAddressBlock] Places API (New) failed to load:', error);
        setMapsState('error');
      }
    };

    setMapsState('loading');
    ensureGoogleMapsLoaded({ requirePlaces: true, timeoutMs: 30000 })
      .then(() => {
        if (!cancelled) void initialise();
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('[PlacesAddressBlock] Maps libraries failed to load:', error);
        reportMapIssue('[PlacesAddressBlock] Google Places autocomplete did not become ready.', { error: error.message });
        setMapsState('error');
      });

    return () => {
      cancelled = true;
      if (suggestionTimerRef.current) window.clearTimeout(suggestionTimerRef.current);
      suggestionRequestRef.current += 1;
      placesApiRef.current = null;
      mapsApiRef.current = null;
      coreApiRef.current = null;
      geocodingApiRef.current = null;
      sessionTokenRef.current = null;
    };
  // Autocomplete must be recreated when the service rules change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceType, role]);

  useEffect(() => {
    const query = inputVal.trim();
    const requestId = suggestionRequestRef.current + 1;
    suggestionRequestRef.current = requestId;
    if (suggestionTimerRef.current) window.clearTimeout(suggestionTimerRef.current);
    setSuggestionError('');
    if (mapsState !== 'ready' || isSelected || query.length < 3 || !placesApiRef.current) {
      setSuggestions([]);
      setSuggestionsLoading(false);
      return undefined;
    }

    setSuggestions([]);
    setSuggestionsLoading(true);
    suggestionTimerRef.current = window.setTimeout(async () => {
      try {
        const request = {
          input: query,
          includedRegionCodes: ['in'],
          language: 'en',
          region: 'in',
          sessionToken: sessionTokenRef.current,
        };
        if (needsSurat(serviceType, role)) {
          request.locationBias = new coreApiRef.current.LatLngBounds(
            { lat: SURAT_CENTER.lat - SURAT_RADIUS_LAT_DELTA, lng: SURAT_CENTER.lng - SURAT_RADIUS_LNG_DELTA },
            { lat: SURAT_CENTER.lat + SURAT_RADIUS_LAT_DELTA, lng: SURAT_CENTER.lng + SURAT_RADIUS_LNG_DELTA }
          );
        }
        const { suggestions: nextSuggestions = [] } = await placesApiRef.current.AutocompleteSuggestion.fetchAutocompleteSuggestions(request);
        if (requestId === suggestionRequestRef.current) {
          setSuggestions(nextSuggestions.filter((suggestion) => suggestion.placePrediction));
        }
      } catch (error) {
        if (requestId === suggestionRequestRef.current) {
          console.error('[PlacesAddressBlock] Autocomplete suggestions request failed:', error);
          setMapsState('error');
          setSuggestions([]);
          setSuggestionError('Address search is temporarily unavailable. Enter the complete address manually or choose from the map.');
        }
      } finally {
        if (requestId === suggestionRequestRef.current) setSuggestionsLoading(false);
      }
    }, 300);

    return () => {
      if (suggestionTimerRef.current) window.clearTimeout(suggestionTimerRef.current);
    };
  }, [inputVal, isSelected, mapsState, role, serviceType]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return undefined;

    // Google decorates the input with a repeating error icon when its API key
    // is rejected. Catch that mutation and switch to a clean manual fallback.
    const observer = new MutationObserver(() => {
      const hasGoogleError = input.classList.contains('gm-err-autocomplete')
        || input.style.backgroundImage.includes('icon_error.png')
        || input.placeholder === 'Oops! Something went wrong.'
        || detectGoogleMapsAuthError();
      if (hasGoogleError) {
        input.classList.remove('gm-err-autocomplete');
        input.style.removeProperty('background-image');
        input.removeAttribute('disabled');
        input.placeholder = needsSurat(serviceType, role)
          ? 'Enter a complete address in Surat'
          : 'Enter a complete drop address in India';
        setMapsState('error');
      }
    });
    observer.observe(input, { attributes: true, attributeFilter: ['class', 'style', 'disabled', 'placeholder'] });
    return () => observer.disconnect();
  }, [role, serviceType]);

  useEffect(() => {
    if (isSelected && inputVal) {
      onChange({ ...value, address: inputVal, floor, liftAvailable });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floor, liftAvailable]);

  const requestCurrentLocation = () => {
    if (!navigator.geolocation) {
      setInvalid('Browser location is not available. Please search the address manually.');
      return;
    }

    cancelLocationRef.current?.();
    setLocating(true);
    cancelLocationRef.current = getFreshCurrentPosition(
      async ({ coords }) => {
        try {
          if (!geocodingApiRef.current?.Geocoder) {
            const [, geocoding] = await ensureGoogleMapsLoaded({ timeoutMs: 30000 });
            if (!mountedRef.current) return;
            geocodingApiRef.current = geocoding;
          }
          if (!mountedRef.current) return;
          if (!geocodingApiRef.current?.Geocoder) throw new Error('Geocoder unavailable');
          const geocoder = new geocodingApiRef.current.Geocoder();
          const origin = { lat: coords.latitude, lng: coords.longitude };
          geocoder.geocode({ location: origin, region: 'IN', language: 'en' }, (results, status) => {
            if (!mountedRef.current) return;
            setLocating(false);
            if (status === 'OK' && results?.[0]) {
              const readablePlace = chooseReadablePlace(results, origin);
              if (readablePlace) acceptPlace({ ...readablePlace, formatted_address: readableAddressFromPlace(readablePlace) });
              else setInvalid('Could not identify a readable address. Please search it manually.');
            } else {
              console.error('[PlacesAddressBlock] Current-location reverse geocoding failed:', status, { origin });
              setInvalid('Could not identify your current address. Please search it manually.');
            }
          });
        } catch (error) {
          if (!mountedRef.current) return;
          console.error('[PlacesAddressBlock] Location service failed:', error);
          setLocating(false);
          setInvalid('Location service load nahi hui. Address manually select karo.');
        }
      },
      () => {
        if (!mountedRef.current) return;
        setLocating(false);
        setInvalid('Location permission was denied. Please allow it or search manually.');
      },
    );
  };

  useEffect(() => {
    if (role !== 'pickup' || mapsState !== 'ready' || value?.address || autoLocationAskedRef.current) return;
    autoLocationAskedRef.current = true;
    requestCurrentLocation();
  // Ask for pickup location once when Google Maps becomes ready.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapsState, role, value?.address]);

  const floorOptions = Array.from({ length: 16 }, (_, i) => ({
    value: i,
    label: i === 0 ? 'Ground Floor' : `${i}${i === 1 ? 'st' : i === 2 ? 'nd' : i === 3 ? 'rd' : 'th'} Floor`,
  }));
  const mapInitialValue = useMemo(() => value || { address: inputVal }, [inputVal, value]);

  const placeholder = needsSurat(serviceType, role)
    ? 'Search an address in Surat'
    : 'Search a drop address anywhere in India';
  const dropDistanceFromSurat = serviceType === 'local' && role === 'drop' ? distanceFromSuratKm(value) : null;
  const showIntercityHandoff = Boolean(onIntercityHandoff && visibleAddress(value) && dropDistanceFromSurat !== null && dropDistanceFromSurat > SURAT_SERVICE_RADIUS_KM);

  return (
    <div className={cn('booking-location-card flex min-w-0 flex-col gap-3 rounded-xl border-2 p-2.5 shadow-sm transition-colors sm:gap-4 sm:p-6',
      isSelected ? 'border-primary/30 bg-gradient-to-br from-sky-50 to-white shadow-sky-sm' : validationMsg ? 'border-red-300 bg-red-50' : 'border-sky-100 bg-white hover:border-primary/25')}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className={cn('w-9 h-9 rounded-xl flex items-center justify-center', isSelected ? 'bg-primary text-white' : 'bg-primary-soft')}>
          {isSelected ? <CheckCircle2 className="w-4 h-4" /> : icon}
        </div>
        <h3 className="min-w-0 flex-1 text-base font-black leading-snug text-text-primary">{title}</h3>
        {optional && !isSelected && <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-bold uppercase text-primary ring-1 ring-sky-100 sm:ml-auto">Optional</span>}
        {isSelected && <span className="text-[10px] font-bold bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full uppercase sm:ml-auto">Google verified</span>}
      </div>

      <div className="flex flex-col gap-1">
        <label className="flex min-w-0 items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-text-secondary">
          <MapPin className="w-3.5 h-3.5 text-primary" /> Full Address{optional ? '' : ' *'}
          {optional && <span className="font-semibold normal-case tracking-normal text-text-tertiary">(optional)</span>}
        </label>
        <div className="relative">
          <input
            ref={inputRef}
            type="text"
            value={inputVal}
            onChange={(event) => {
              const nextValue = isCoordinateAddress(event.target.value) ? '' : event.target.value;
              setInputVal(nextValue);
              setSuggestionError('');
              if (optional && !nextValue.trim()) {
                selectedRef.current = false;
                setIsSelected(false);
                setValidationMsg('');
                setHasBlurred(false);
                clearError?.(role);
                onChange(null);
                return;
              }
              if (mapsState === 'error') {
                const error = validateManualAddress(nextValue, serviceType, role);
                if (!error) {
                  selectedRef.current = true;
                  setIsSelected(true);
                  setValidationMsg('');
                  clearError?.(role);
                  onChange(normalizeLocationPayload({ address: nextValue.trim(), floor, liftAvailable, manual: true }));
                  return;
                }
              }
              // A typed value is not a Google-verified place yet. Clear the old
              // coordinates silently so typing stays calm and cannot submit stale data.
              setIsSelected(false);
              selectedRef.current = false;
              setValidationMsg('');
              setHasBlurred(false);
              clearError?.(role);
              onChange(null);
            }}
            onBlur={() => {
              // Let a Google suggestion click finish before showing guidance.
              window.setTimeout(() => {
                const currentAddress = inputRef.current?.value || '';
                if (optional && !currentAddress.trim()) {
                  selectedRef.current = false;
                  setIsSelected(false);
                  setHasBlurred(false);
                  setValidationMsg('');
                  clearError?.(role);
                  onChange(null);
                  return;
                }
                if (mapsState === 'error' && currentAddress.trim()) {
                  const error = validateManualAddress(currentAddress, serviceType, role);
                  if (error) {
                    setHasBlurred(true);
                    setInvalid(error);
                  } else {
                    selectedRef.current = true;
                    setIsSelected(true);
                    setHasBlurred(false);
                    setValidationMsg('');
                    clearError?.(role);
                    onChange(normalizeLocationPayload({ address: currentAddress.trim(), floor, liftAvailable, manual: true }));
                  }
                } else if (currentAddress.trim() && !selectedRef.current) {
                  setHasBlurred(true);
                  setInvalid('Select the exact address from Google Maps suggestions.');
                }
              }, 180);
            }}
            placeholder={placeholder}
            className="booking-input text-sm pr-12 w-full"
            autoComplete="off"
          />
          {suggestionsLoading && <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-xs font-semibold text-primary">Searching…</span>}
          {suggestions.length > 0 && (
            <ul role="listbox" aria-label="Address suggestions" className="absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-xl border border-bg-border bg-white py-1 shadow-xl">
              {suggestions.map((suggestion, index) => {
                const prediction = suggestion.placePrediction;
                return (
                  <li key={`${prediction.placeId}-${index}`} role="presentation">
                    <button
                      type="button"
                      role="option"
                      aria-selected="false"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => { void selectSuggestion(suggestion); }}
                      className="block w-full px-3 py-2.5 text-left text-sm text-text-primary hover:bg-primary-soft"
                    >
                      <span className="block font-bold">{prediction.mainText?.text || prediction.text.toString()}</span>
                      {prediction.secondaryText?.text && <span className="mt-0.5 block text-xs text-text-secondary">{prediction.secondaryText.text}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {mapsState === 'loading' && <Loader2 className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-primary" />}
          {mapsState === 'ready' && (
            <button type="button" onClick={requestCurrentLocation} disabled={locating} title="Use current location"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-lg text-primary hover:bg-primary-soft disabled:opacity-50">
              {locating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Crosshair className="w-4 h-4" />}
            </button>
          )}
        </div>
        {mapsState === 'error' && (
          <p className="booking-location-warning mt-1 flex min-w-0 items-start gap-1 text-xs font-semibold text-amber-700">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> <span className="min-w-0">Maps autocomplete is unavailable. Enter the complete address manually.</span>
          </p>
        )}
        {suggestionError && <p role="alert" className="mt-1 text-xs font-semibold text-amber-700">{suggestionError}</p>}
        {mapsState === 'ready' && !isSelected && inputVal.trim().length >= 3 && !suggestionsLoading && !suggestionError && suggestions.length === 0 && (
          <p className="mt-1 text-xs font-semibold text-text-secondary">No matching addresses found. Try a more complete address.</p>
        )}
        {validationMsg && mapsState !== 'error' && (hasBlurred || validationMsg !== 'Select the exact address from Google Maps suggestions.') && (
          <p className="booking-location-error mt-1 flex min-w-0 items-start gap-1 text-xs font-semibold text-red-600">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> <span className="min-w-0">{validationMsg}</span>
          </p>
        )}
        {showIntercityHandoff && (
          <button
            type="button"
            onClick={onIntercityHandoff}
            className="mt-1 inline-flex w-fit items-center gap-2 rounded-xl border border-orange-200 bg-orange-50 px-3 py-2 text-left text-xs font-semibold leading-5 text-orange-700 transition hover:border-orange-300 hover:bg-orange-100"
          >
            Want to drop outside Surat? Continue with Intercity Shifting.
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </button>
        )}
        <p className="text-[11px] text-primary font-medium mt-0.5">
          {needsSurat(serviceType, role) ? 'Surat' : 'Drop can be anywhere within India'}
        </p>
        {mapsState !== 'error' && (
          <button type="button" onClick={() => setMapOpen(true)} className="booking-map-button mt-2 inline-flex w-fit items-center gap-2 rounded-xl border border-primary/20 bg-white px-3 py-2 text-xs font-black text-primary shadow-xs transition hover:bg-primary-soft">
            <MapIcon className="h-3.5 w-3.5" />
            Choose from map
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label className="flex min-w-0 items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-text-secondary"><Layers className="w-3.5 h-3.5 text-primary" /> Floor Level</label>
          <select value={floor} onChange={(event) => setFloor(Number(event.target.value))} className="booking-input text-sm appearance-none">
            {floorOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs font-bold text-text-secondary uppercase tracking-wider">Service Lift</label>
          <div className="grid h-[50px] grid-cols-2 gap-2 rounded-2xl border border-bg-border bg-white p-1">
            {[
              ['yes', 'Yes', true],
              ['no', 'No', false],
            ].map(([key, label, nextValue]) => (
              <label key={key} className={cn('flex cursor-pointer select-none items-center justify-center rounded-xl text-sm font-bold transition',
                liftAvailable === nextValue ? 'bg-primary text-white shadow-sky-sm' : 'text-text-secondary hover:bg-primary-soft')}>
                <input
                  type="radio"
                  name={`${role}-service-lift`}
                  checked={liftAvailable === nextValue}
                  onChange={() => setLiftAvailable(nextValue)}
                  className="sr-only"
                />
                {label}
              </label>
            ))}
          </div>
        </div>
      </div>
      <MapPickerModal open={mapOpen} title={title} role={role} serviceType={serviceType} initialValue={mapInitialValue} onClose={() => setMapOpen(false)} onPick={acceptMapLocation} />
    </div>
  );
}

function getEstimatedDistanceKM(pickup, drop) {
  const pickupLat = Number(pickup?.lat);
  const pickupLng = Number(pickup?.lng);
  const dropLat = Number(drop?.lat);
  const dropLng = Number(drop?.lng);
  if (![pickupLat, pickupLng, dropLat, dropLng].every(Number.isFinite)) return null;
  return getDistanceKM(pickupLat, pickupLng, dropLat, dropLng) || null;
}

export default function LocationStep({ onSubmit, initialData = {}, serviceType = 'local', pricingRule = null, onIntercityHandoff }) {
  const updateBookingData = useBookingStore((state) => state.updateBookingData);
  const [pickupData, setPickupData] = useState(initialData.pickupLocation || null);
  const [dropData, setDropData] = useState(initialData.dropLocation || null);
  const [distanceKm, setDistanceKm] = useState(initialData.distance || initialData.distanceKm || null);
  const [distanceLoading, setDistanceLoading] = useState(false);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const submitErrorRef = useRef(null);
  const labour = serviceType === 'labour';
  const dropOptional = labour;
  const localDropDistanceFromSurat = serviceType === 'local' ? distanceFromSuratKm(dropData) : null;
  const localDropOutsideRadius = localDropDistanceFromSurat !== null && localDropDistanceFromSurat > SURAT_SERVICE_RADIUS_KM;
  const handleIntercityHandoff = () => {
    onIntercityHandoff?.({
      pickupLocation: pickupData,
      dropLocation: dropData,
      ...(distanceKm && dropData?.address ? { distance: distanceKm, distanceKm } : {}),
    });
  };

  const handleError = (role, message) => setErrors((previous) => ({ ...previous, [role]: message }));
  const clearError = (role) => setErrors((previous) => {
    const next = { ...previous };
    delete next[role];
    return next;
  });

  const updatePickupData = (nextLocation) => {
    setPickupData(nextLocation);
    updateBookingData({ pickupLocation: nextLocation });
  };
  const updateDropData = (nextLocation) => {
    setDropData(nextLocation);
    updateBookingData({ dropLocation: nextLocation });
  };

  useEffect(() => {
    let cancelled = false;
    if (!pickupData?.lat || !pickupData?.lng || !dropData?.lat || !dropData?.lng) {
      setDistanceKm(null);
      return undefined;
    }
    setDistanceLoading(true);
    const km = getEstimatedDistanceKM(pickupData, dropData);
    if (!cancelled) {
      setDistanceKm(km);
      setDistanceLoading(false);
    }
    return () => { cancelled = true; };
  }, [dropData, pickupData]);

  const handleSubmit = (extra = {}) => {
    setSubmitError('');
    if (!pickupData?.address || (!pickupData?.manual && (!pickupData?.lat || !pickupData?.lng))) return setSubmitError('Enter or select a valid pickup location.');
    if (!dropOptional && (!dropData?.address || (!dropData?.manual && (!dropData?.lat || !dropData?.lng)))) return setSubmitError('Enter or select a valid drop location.');
    if (Object.keys(errors).length) return setSubmitError('Please fix the location errors before continuing.');
    if (localDropOutsideRadius) return setSubmitError(suratRadiusMessage('local', 'drop'));
    onSubmit({
      pickupLocation: pickupData,
      dropLocation: dropData?.address ? dropData : null,
      ...(distanceKm && dropData?.address ? { distance: distanceKm, distanceKm } : {}),
      ...extra,
    });
  };

  const labels = {
    local: { pickup: 'Pickup Location (Surat)', drop: 'Drop Location (Surat)' },
    intercity: { pickup: 'Pickup Location (Surat)', drop: 'Drop Location (Anywhere in India)' },
    labour: { pickup: 'Pickup / Work Location (Surat)', drop: 'Drop / Work End Location (optional)' },
  }[serviceType] || { pickup: 'Pickup Location (Surat)', drop: 'Drop Location (Anywhere in India)' };
  const freeTruck = pricingRule?.labourPricing?.trucks?.find((item) => item.isFree);
  const freeEmployees = pricingRule?.labourPricing?.employeeRates?.filter((item) => item.isFree).sort((a, b) => Number(b.employees) - Number(a.employees))[0];
  const freeHours = pricingRule?.labourPricing?.hourlyRates?.filter((item) => item.isFree).sort((a, b) => Number(b.hours) - Number(a.hours))[0];

  useEffect(() => {
    if (!submitError || typeof window === 'undefined') return;
    if (window.matchMedia('(max-width: 640px)').matches) {
      submitErrorRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    submitErrorRef.current?.focus({ preventScroll: true });
  }, [submitError]);

  return (
    <div className="flex min-w-0 flex-col gap-4 text-left sm:gap-6">
      <div className="flex flex-col gap-1">
        <h3 className="text-2xl font-bold text-text-primary" style={{ fontFamily: 'var(--font-heading)' }}>Pickup &amp; Drop Locations</h3>
        <p className="text-sm text-text-secondary font-medium">Search and select an exact Google Maps address, or use your current location.</p>
      </div>
      {submitError && (
        <div
          ref={submitErrorRef}
          tabIndex={-1}
          role="alert"
          className="booking-submit-error flex scroll-mt-4 items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700 outline-none"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span className="min-w-0">{submitError}</span>
        </div>
      )}
      <PlacesAddressBlock title={labels.pickup} icon={<MapPin className="w-4 h-4 text-primary" />} role="pickup" serviceType={serviceType}
        value={pickupData} onChange={updatePickupData} onError={handleError} clearError={clearError} />
      <div className="flex items-center gap-3"><div className="flex-1 h-px bg-bg-border" /><ArrowRight className="w-4 h-4 text-primary" /><div className="flex-1 h-px bg-bg-border" /></div>
      <PlacesAddressBlock title={labels.drop} icon={<Building2 className="w-4 h-4 text-primary" />} role="drop" serviceType={serviceType}
        value={dropData} onChange={updateDropData} onError={handleError} clearError={clearError} optional={dropOptional} onIntercityHandoff={handleIntercityHandoff} />
      {labour && pricingRule && (
        <div className="booking-base-package rounded-3xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-5 shadow-sm">
          <p className="text-xs font-black uppercase tracking-wider text-emerald-700">Base package includes</p>
          <p className="mt-1 text-sm font-semibold text-text-secondary">Use this package directly, or customize truck, employees, and hours in the next steps.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <BaseChip icon={Truck} label="Truck" value={freeTruck ? `${freeTruck.name}${freeTruck.capacityKg ? ` - ${freeTruck.capacityKg} kg` : ''}` : 'Not set'} />
            <BaseChip icon={Users} label="Employees" value={freeEmployees ? `${freeEmployees.employees} employee(s)` : 'Not set'} />
            <BaseChip icon={Clock} label="Hours" value={freeHours ? `${freeHours.hours} hour(s)` : 'Not set'} />
          </div>
          {(freeTruck || freeEmployees || freeHours) && (
            <button type="button" onClick={() => handleSubmit({ useBasePackage: true, selectedTruck: freeTruck?.key || freeTruck?.id || null, truckType: freeTruck?.key || freeTruck?.id || null, employeeCount: Number(freeEmployees?.employees || 1), employeeRatePrice: 0, hoursCount: Number(freeHours?.hours || 1), hourlyRatePerEmployee: 0 })} className="mt-4 w-full rounded-2xl bg-emerald-600 px-5 py-3.5 text-sm font-black text-white shadow-lg shadow-emerald-100 transition hover:bg-emerald-700">Continue With Base Package</button>
          )}
        </div>
      )}
      <div className="booking-location-note rounded-2xl border border-primary/15 bg-gradient-to-r from-sky-50 to-white p-4 text-xs font-bold leading-5 text-primary shadow-xs">
        {labour ? 'Pickup/work location is required. Drop/work-end location is optional for Labour & Vehicle bookings.' : serviceType === 'intercity' ? 'Pickup must be in Surat; drop can be anywhere in India.' : 'This service supports pickup and drop in Surat.'}
      </div>
      <BookingActionBar onBack={undefined} onNext={() => handleSubmit()} nextLabel={labour ? 'Customize Package' : 'Next Step'} />
    </div>
  );
}

export { LocationStep };

function BaseChip({ icon: Icon, label, value }) {
  return <div className="booking-base-chip flex items-start gap-3 rounded-2xl bg-white px-3 py-3 ring-1 ring-emerald-100"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-100 text-emerald-700"><Icon className="h-4.5 w-4.5" /></span><span><span className="block text-[10px] font-black uppercase tracking-wide text-emerald-600">{label}</span><span className="mt-0.5 block text-sm font-bold text-text-primary">{value}</span></span></div>;
}
