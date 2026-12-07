'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  MapPin,
  Plus,
  Home,
  Briefcase,
  CheckCircle2,
  Trash2,
  Edit2,
  Star,
  Loader2,
  Building,
  User,
  Phone,
  ShieldCheck,
  Check,
} from 'lucide-react';
import { useLocaleStore } from '@/store/useLocaleStore';
import { deduplicateAddresses, useAddressStore } from '@/store/useAddressStore';
import { useBookingStore } from '@/store/useBookingStore';
import { useLocationStore } from '@/store/useLocationStore';
import { useAuthStore } from '@/store/useAuthStore';
import { useCustomerStore } from '@/store/useCustomerStore';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Dialog } from '@/components/ui/Dialog';
import { Address, CustomerProfile } from '@/types';
import { apiDelete, apiGet, apiPatch, apiPost } from '@/lib/api';
import { toast } from 'sonner';
import {
  validateEgyptianPhone,
  VALID_EGYPTIAN_PREFIXES,
} from '@/lib/validation/phoneValidation';
import { validateCustomerName, sanitizeNameString } from '@/lib/validation/nameValidation';
import { autoTranslate } from '@/lib/i18n/autoTranslate';

export interface StepAddressProps {
  adminBooking?: {
    customer: CustomerProfile;
    address: Address | null;
    onAddressChange: (address: Address | null) => void;
  };
}

export function StepAddress({ adminBooking }: StepAddressProps = {}) {
  const isAdminContext = Boolean(adminBooking);
  const targetCustomer = adminBooking?.customer;
  const { t, locale } = useLocaleStore();
  const {
    addresses: customerAddresses,
    fetchAddresses,
    addAddress,
    updateAddress,
    deleteAddress,
    setDefaultAddress,
    clearAddresses,
  } = useAddressStore();
  const adminAddressPath = isAdminContext && targetCustomer?.id
    ? `/addresses/admin/customers/${encodeURIComponent(targetCustomer.id)}`
    : null;
  const [adminAddresses, setAdminAddresses] = useState<Address[]>([]);
  const [adminAddressesLoading, setAdminAddressesLoading] = useState(Boolean(adminAddressPath));
  const [adminAddressesError, setAdminAddressesError] = useState(false);
  const [addressReload, setAddressReload] = useState(0);
  const addresses = isAdminContext ? adminAddresses : customerAddresses;
  const booking = useBookingStore();
  const selectedAddress = adminBooking ? adminBooking.address : booking.selectedAddress;
  const setAddress = adminBooking ? adminBooking.onAddressChange : booking.setAddress;
  const { setGuestInfo, nextStep } = booking;
  const guestName = adminBooking ? targetCustomer?.name : booking.guestName;
  const guestPhone = adminBooking ? targetCustomer?.phone : booking.guestPhone;
  const user = useAuthStore((s) => isAdminContext ? null : s.user);
  const isAuthenticated = useAuthStore((s) => !isAdminContext && s.isAuthenticated);
  const isAr = locale === 'ar';

  const hasSavedAddressesAccount = Boolean(
    (isAuthenticated && !!user) || (isAdminContext && !!targetCustomer)
  );
  const showSavedAddressesList = Boolean(
    hasSavedAddressesAccount && addresses.length > 0
  );

  const { governorates, fetchLocations, isLoading: isLocationsLoading } = useLocationStore();

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [isEditingExisting, setIsEditingExisting] = useState(false);

  // Form State
  const [label, setLabel] = useState('المنزل');
  const [governorateId, setGovernorateId] = useState('');
  const [cityId, setCityId] = useState('');
  const [area, setArea] = useState('');
  const [building, setBuilding] = useState('');
  const [floor, setFloor] = useState('');
  const [apartment, setApartment] = useState('');
  const [landmark, setLandmark] = useState('');
  const [notes, setNotes] = useState('');

  const initialPhone = isAdminContext
    ? (targetCustomer?.phone || '')
    : (isAuthenticated && user?.phone ? user.phone : (guestPhone || ''));
  const initialName = isAdminContext
    ? (targetCustomer?.name || '')
    : (guestName || (isAuthenticated ? user?.name : '') || '');

  const [guestPhoneInput, setGuestPhoneInput] = useState(initialPhone);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [guestNameInput, setGuestNameInput] = useState(initialName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Synchronize customer phone/name in admin context or authenticated session
  useEffect(() => {
    if (targetCustomer) {
      if (targetCustomer.phone) setGuestPhoneInput(targetCustomer.phone);
      if (targetCustomer.name) {
        setGuestNameInput(targetCustomer.name);
        setNameError(null);
      }
    } else if (isAuthenticated && user) {
      if (user.phone && !guestPhoneInput) setGuestPhoneInput(user.phone);
      if (user.name && !guestNameInput) {
        setGuestNameInput(user.name);
        setNameError(null);
      }
    }
  }, [isAdminContext, targetCustomer, isAuthenticated, user]);

  const handleGuestNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isAdminContext) return;
    const val = e.target.value;
    setGuestNameInput(val);
    setGuestInfo(val, guestPhoneInput);

    const clean = sanitizeNameString(val);
    if (!clean) {
      if (nameTouched) {
        setNameError(isAr ? 'يرجى إدخال اسم العميل.' : 'Please enter customer name.');
      } else {
        setNameError(null);
      }
      return;
    }

    const res = validateCustomerName(val, isAr);
    if (!res.isValid) {
      setNameError(res.message || null);
    } else {
      setNameError(null);
    }
  };

  const handleGuestNameBlur = () => {
    setNameTouched(true);
    const res = validateCustomerName(guestNameInput, isAr);
    setNameError(res.isValid ? null : res.message || null);
  };

  const handleGuestPhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isAdminContext) return;
    const rawVal = e.target.value;

    if (/[^0-9]/.test(rawVal)) {
      setPhoneError(isAr ? 'يرجى إدخال أرقام فقط دون مسافات أو رموز.' : 'Please enter numbers only without spaces or symbols.');
    } else {
      setPhoneError(null);
    }

    const digits = rawVal.replace(/[^0-9]/g, '').slice(0, 11);
    setGuestPhoneInput(digits);
    setGuestInfo(guestNameInput, digits);

    if (digits.length >= 3) {
      const prefix = digits.slice(0, 3);
      if (!VALID_EGYPTIAN_PREFIXES.includes(prefix as any)) {
        setPhoneError(
          isAr
            ? 'رقم الهاتف يجب أن يبدأ بـ 010 أو 011 أو 012 أو 015.'
            : 'Phone number must start with 010, 011, 012, or 015.'
        );
      } else if (digits.length === 11) {
        setPhoneError(null);
      } else if (phoneTouched) {
        setPhoneError(
          isAr
            ? 'رقم الهاتف يجب أن يتكون من 11 رقمًا.'
            : 'Phone number must be 11 digits.'
        );
      }
    } else if (digits.length === 0 && phoneTouched) {
      setPhoneError(
        isAr ? 'يرجى إدخال رقم الهاتف للتواصل.' : 'Please enter contact phone number.'
      );
    } else {
      setPhoneError(null);
    }
  };

  const handleGuestPhoneBlur = () => {
    setPhoneTouched(true);
    if (!guestPhoneInput.trim()) {
      setPhoneError(
        isAr ? 'يرجى إدخال رقم الهاتف للتواصل.' : 'Please enter contact phone number.'
      );
      return;
    }
    const val = validateEgyptianPhone(guestPhoneInput);
    if (!val.isValid) {
      setPhoneError(val.message || (isAr ? 'يرجى إدخال رقم هاتف مصري صحيح.' : 'Please enter a valid Egyptian phone number.'));
    } else {
      setPhoneError(null);
    }
  };

  // Prefill form from existing selectedAddress if available
  useEffect(() => {
    if (selectedAddress) {
      if (selectedAddress.label) setLabel(selectedAddress.label);
      if (selectedAddress.governorateId) setGovernorateId(selectedAddress.governorateId);
      if (selectedAddress.cityId) setCityId(selectedAddress.cityId);
      if (selectedAddress.area) setArea(selectedAddress.area);
      if (selectedAddress.building) setBuilding(selectedAddress.building);
      if (selectedAddress.floor) setFloor(selectedAddress.floor);
      if (selectedAddress.apartment) setApartment(selectedAddress.apartment);
      if (selectedAddress.landmark) setLandmark(selectedAddress.landmark);
      if (selectedAddress.notes || selectedAddress.details) {
        setNotes(selectedAddress.notes || selectedAddress.details || '');
      }
      if (selectedAddress.customerPhone && !guestPhoneInput) {
        setGuestPhoneInput(selectedAddress.customerPhone);
      }
      if (selectedAddress.customerName && !guestNameInput) {
        setGuestNameInput(selectedAddress.customerName);
      }
    }
  }, [selectedAddress]);

  // Fetch active locations and customer addresses on mount
  useEffect(() => {
    fetchLocations(false);
    if (isAdminContext) return;
    if (isAuthenticated && user?.phone) {
      fetchAddresses(user.phone);
    } else {
      clearAddresses();
    }
  }, [fetchLocations, fetchAddresses, clearAddresses, isAuthenticated, user?.phone, isAdminContext]);

  useEffect(() => {
    if (!adminAddressPath) return;
    let active = true;
    setAdminAddressesLoading(true);
    setAdminAddressesError(false);
    apiGet<Address[]>(adminAddressPath, { isAdmin: true })
      .then(({ data }) => {
        if (active) setAdminAddresses(deduplicateAddresses(data.filter(address => address.customerId === targetCustomer?.id).map(address => ({
          ...address,
          governorate: address.governorateNameSnapshot || address.governorate,
          city: address.cityNameSnapshot || address.city,
        }))));
      })
      .catch(() => { if (active) setAdminAddressesError(true); })
      .finally(() => { if (active) setAdminAddressesLoading(false); });
    return () => { active = false; };
  }, [adminAddressPath, addressReload, targetCustomer?.id]);

  // Filter only active governorates from backend
  const activeGovernorates = useMemo(() => {
    return (governorates || []).filter((g) => g.active !== false);
  }, [governorates]);

  // Selected Governorate object
  const currentGov = useMemo(() => {
    if (!activeGovernorates || activeGovernorates.length === 0) return null;
    return (
      activeGovernorates.find(
        (g) => g.id === governorateId || (g as any)._id === governorateId
      ) || activeGovernorates[0]
    );
  }, [activeGovernorates, governorateId]);

  // Active cities belonging to the selected governorate
  const activeCities = useMemo(() => {
    if (!currentGov) return [];
    return (currentGov.cities || []).filter((c) => c.active !== false);
  }, [currentGov]);

  // Selected City object
  const currentCity = useMemo(() => {
    if (!activeCities || activeCities.length === 0) return null;
    return (
      activeCities.find(
        (c) => c.id === cityId || (c as any)._id === cityId
      ) || activeCities[0]
    );
  }, [activeCities, cityId]);

  // Synchronize defaults whenever activeGovernorates change
  useEffect(() => {
    if (activeGovernorates.length > 0) {
      const govValid = activeGovernorates.some(
        (g) => g.id === governorateId || (g as any)._id === governorateId
      );
      if (!governorateId || !govValid) {
        const firstGov = activeGovernorates[0];
        const firstGovId = firstGov.id || (firstGov as any)._id;
        setGovernorateId(firstGovId);
        const validCity = (firstGov.cities || []).find((c) => c.active !== false);
        setCityId(validCity ? (validCity.id || (validCity as any)._id) : '');
      } else if (currentGov) {
        const cities = (currentGov.cities || []).filter((c) => c.active !== false);
        const cityValid = cities.some(
          (c) => c.id === cityId || (c as any)._id === cityId
        );
        if (!cityId || !cityValid) {
          const firstCity = cities[0];
          setCityId(firstCity ? (firstCity.id || (firstCity as any)._id) : '');
        }
      }
    }
  }, [activeGovernorates, governorateId, cityId, currentGov]);

  // When governorate changes, auto-select first active city of that governorate
  const handleGovernorateChange = (newGovId: string) => {
    setGovernorateId(newGovId);
    const targetGov = activeGovernorates.find(
      (g) => g.id === newGovId || (g as any)._id === newGovId
    );
    const validCity = (targetGov?.cities || []).find((c) => c.active !== false);
    setCityId(validCity ? (validCity.id || (validCity as any)._id) : '');
  };

  // Auto-select default/saved address ONLY if returning customer with authenticated account
  useEffect(() => {
    if (!hasSavedAddressesAccount) return;

    if (addresses.length > 0) {
      if (!selectedAddress) {
        const defaultAddr = addresses.find((a) => a.isDefault) || addresses[0];
        setAddress(defaultAddr);
        if (defaultAddr.customerPhone && !guestPhoneInput) {
          setGuestPhoneInput(defaultAddr.customerPhone);
        }
        if (defaultAddr.customerName && !guestNameInput) {
          setGuestNameInput(defaultAddr.customerName);
        }
      } else {
        if (selectedAddress.customerPhone && !guestPhoneInput) {
          setGuestPhoneInput(selectedAddress.customerPhone);
        }
        if (selectedAddress.customerName && !guestNameInput) {
          setGuestNameInput(selectedAddress.customerName);
        }
      }
    }
  }, [hasSavedAddressesAccount, addresses, selectedAddress, setAddress, guestPhoneInput, guestNameInput]);

  // Keep booking store guest info synchronized with selected address or authenticated user
  useEffect(() => {
    if (isAdminContext) return;
    const currentName = guestNameInput || guestName || selectedAddress?.customerName || user?.name || '';
    const currentPhone = guestPhoneInput || guestPhone || selectedAddress?.customerPhone || user?.phone || '';
    if (currentName || currentPhone) {
      setGuestInfo(currentName, currentPhone);
    }
  }, [guestNameInput, guestPhoneInput, guestName, guestPhone, selectedAddress, user, setGuestInfo, isAdminContext]);

  // Auto-sync draft address to booking store if user fills form without clicking inner submit button
  useEffect(() => {
    if (!isAdminContext && addresses.length === 0 && area.trim() && currentGov && currentCity) {
      const activeName = (!isAuthenticated ? guestNameInput : (guestNameInput || user?.name || '')).trim();
      const activePhone = (!isAuthenticated ? guestPhoneInput : (guestPhoneInput || user?.phone || '')).trim();

      const draftAddress: Address = {
        id: selectedAddress?.id || 'draft-address',
        label: label.trim() || 'المنزل',
        governorateId: currentGov.id || (currentGov as any)._id || governorateId,
        governorateNameSnapshot: isAr ? currentGov.name : (currentGov.nameEn || currentGov.name || ''),
        cityId: currentCity.id || (currentCity as any)._id || cityId,
        cityNameSnapshot: isAr ? currentCity.name : (currentCity.nameEn || currentCity.name || ''),
        governorate: isAr ? currentGov.name : (currentGov.nameEn || currentGov.name || ''),
        city: isAr ? currentCity.name : (currentCity.nameEn || currentCity.name || ''),
        area: area.trim(),
        building: building.trim(),
        floor: floor.trim(),
        apartment: apartment.trim(),
        landmark: landmark.trim(),
        notes: notes.trim(),
        details: notes.trim() || landmark.trim(),
        customerName: activeName || undefined,
        customerPhone: activePhone || undefined,
      };

      if (
        !selectedAddress ||
        selectedAddress.area !== draftAddress.area ||
        selectedAddress.cityId !== draftAddress.cityId ||
        selectedAddress.governorateId !== draftAddress.governorateId ||
        selectedAddress.customerName !== draftAddress.customerName ||
        selectedAddress.customerPhone !== draftAddress.customerPhone ||
        selectedAddress.building !== draftAddress.building ||
        selectedAddress.floor !== draftAddress.floor ||
        selectedAddress.apartment !== draftAddress.apartment ||
        selectedAddress.landmark !== draftAddress.landmark
      ) {
        setAddress(draftAddress);
      }
    }
  }, [
    addresses.length,
    isAdminContext,
    area,
    currentGov,
    currentCity,
    governorateId,
    cityId,
    label,
    building,
    floor,
    apartment,
    landmark,
    notes,
    guestNameInput,
    guestPhoneInput,
    isAuthenticated,
    user?.name,
    user?.phone,
    isAr,
    setAddress,
    selectedAddress,
  ]);

  // Reset form
  const resetForm = () => {
    setEditingAddressId(null);
    setLabel('المنزل');
    if (activeGovernorates[0]) {
      const firstGov = activeGovernorates[0];
      setGovernorateId(firstGov.id || (firstGov as any)._id);
      const firstCity = (firstGov.cities || []).find((c) => c.active !== false);
      setCityId(firstCity ? (firstCity.id || (firstCity as any)._id) : '');
    } else {
      setGovernorateId('');
      setCityId('');
    }
    setArea('');
    setBuilding('');
    setFloor('');
    setApartment('');
    setLandmark('');
    setNotes('');
    setNameError(null);
    setNameTouched(false);
  };

  // Open Edit Modal
  const handleOpenEdit = (addr: Address, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingAddressId(addr.id || (addr as any)._id);
    setLabel(addr.label || 'المنزل');
    setGovernorateId(addr.governorateId || '');
    setCityId(addr.cityId || '');
    setArea(addr.area || '');
    setBuilding(addr.building || '');
    setFloor(addr.floor || '');
    setApartment(addr.apartment || '');
    setLandmark(addr.landmark || '');
    setNotes(addr.notes || addr.details || '');
    setIsModalOpen(true);
  };

  // Handle Save (Create or Update)
  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!currentGov || !currentCity) {
      toast.error(isAr ? 'يرجى اختيار المحافظة والمدينة المتاحة' : 'Please select a valid governorate and city');
      return;
    }

    // Customer name validation (mandatory)
    const activeName = (!isAuthenticated ? guestNameInput : (guestNameInput || user?.name || '')).trim();
    const nameVal = validateCustomerName(activeName, isAr);
    if (!nameVal.isValid) {
      setNameTouched(true);
      setNameError(nameVal.message || (isAr ? 'يرجى إدخال اسم العميل.' : 'Please enter customer name.'));
      toast.error(nameVal.message || (isAr ? 'يرجى إدخال اسم العميل.' : 'Please enter customer name.'));
      return;
    }
    setNameError(null);
    const effectiveName = activeName;

    // Contact phone validation (mandatory)
    const activePhone = (!isAuthenticated ? guestPhoneInput : (guestPhoneInput || user?.phone || '')).trim();
    if (!activePhone) {
      setPhoneTouched(true);
      setPhoneError(isAr ? 'يرجى إدخال رقم الهاتف للتواصل.' : 'Please enter contact phone number.');
      toast.error(isAr ? 'يرجى إدخال رقم الهاتف للتواصل.' : 'Please enter contact phone number.');
      return;
    }
    const phoneVal = validateEgyptianPhone(activePhone);
    if (!phoneVal.isValid) {
      setPhoneTouched(true);
      setPhoneError(phoneVal.message || (isAr ? 'يرجى إدخال رقم هاتف مصري صحيح.' : 'Please enter a valid Egyptian phone number.'));
      toast.error(phoneVal.message || (isAr ? 'يرجى إدخال رقم هاتف مصري صحيح.' : 'Please enter a valid Egyptian phone number.'));
      return;
    }
    setPhoneError(null);
    const effectivePhone = activePhone;

    if (!area.trim()) {
      toast.error(isAr ? 'يرجى إدخال اسم المنطقة أو الشارع' : 'Please enter the street or area details');
      return;
    }

    setIsSubmitting(true);
    try {
      // Check if customer account is deactivated by admin
      if (effectivePhone) {
        try {
          const customerStore = useCustomerStore.getState();
          const matched = customerStore.customers.find((c) => c.phone === effectivePhone);
          if (matched && (matched.status === 'inactive' || matched.status === 'suspended')) {
            toast.error(
              isAr
                ? 'تم تعطيل هذا الحساب من قِبل إدارة كلينزو. يرجى التواصل مع خدمة العملاء.'
                : 'This account has been deactivated by Cleanzo admin. Please contact customer support.'
            );
            setIsSubmitting(false);
            return;
          }
        } catch {
          // Continue
        }
      }

      if (!isAdminContext && (effectivePhone || effectiveName)) {
        setGuestInfo(effectiveName, effectivePhone);
      }

      const addressPayload = {
        label: label.trim() || 'المنزل',
        governorateId: currentGov?.id || (currentGov as any)?._id || governorateId,
        governorateNameSnapshot: isAr ? (currentGov?.name || '') : (currentGov?.nameEn || currentGov?.name || ''),
        cityId: currentCity?.id || (currentCity as any)?._id || cityId,
        cityNameSnapshot: isAr ? (currentCity?.name || '') : (currentCity?.nameEn || currentCity?.name || ''),
        governorate: isAr ? (currentGov?.name || '') : (currentGov?.nameEn || currentGov?.name || ''),
        city: isAr ? (currentCity?.name || '') : (currentCity?.nameEn || currentCity?.name || ''),
        area: area.trim(),
        building: building.trim(),
        floor: floor.trim(),
        apartment: apartment.trim(),
        landmark: landmark.trim(),
        notes: notes.trim(),
        details: notes.trim() || landmark.trim(),
        customerName: effectiveName || undefined,
        customerPhone: effectivePhone || undefined,
      };

      if (isAdminContext) {
        if (!adminAddressPath) throw new Error(isAr ? 'اختر عميلًا لحفظ العنوان' : 'Select a customer to save the address');
        const { data } = editingAddressId
          ? await apiPatch<Address>(`${adminAddressPath}/${encodeURIComponent(editingAddressId)}`, addressPayload, { isAdmin: true })
          : await apiPost<Address>(adminAddressPath, addressPayload, { isAdmin: true });
        if (data.customerId !== targetCustomer?.id || !data.id) {
          throw new Error(isAr ? 'تعذر تأكيد حفظ العنوان لهذا العميل' : 'Could not confirm the address for this customer');
        }
        const savedAddress = { ...addressPayload, ...data };
        setAdminAddresses(current => deduplicateAddresses([savedAddress, ...current.filter(address => address.id !== savedAddress.id)]));
        setAddress(savedAddress);
        toast.success(isAr ? 'تم حفظ عنوان العميل' : 'Customer address saved');
      } else if (editingAddressId) {
        await updateAddress(editingAddressId, addressPayload);
        const updatedObj: Address = {
          ...addressPayload,
          id: editingAddressId,
        };
        setAddress(updatedObj);
        toast.success(isAr ? 'تم تحديث بيانات العنوان بنجاح' : 'Address updated successfully');
      } else {
        const created = await addAddress({
          ...addressPayload,
          isDefault: addresses.length === 0,
        });
        setAddress(created);
        toast.success(isAr ? 'تم حفظ العنوان بنجاح' : 'Address saved successfully');
      }

      setIsEditingExisting(false);
      setIsModalOpen(false);
      if (!isAdminContext) {
        nextStep();
      }
    } catch (err: any) {
      toast.error(err.message || (isAr ? 'فشل حفظ العنوان' : 'Failed to save address'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirm(isAr ? 'هل أنت متأكد من حذف هذا العنوان؟' : 'Are you sure you want to delete this address?')) {
      try {
        if (adminAddressPath) {
          await apiDelete(`${adminAddressPath}/${encodeURIComponent(id)}`, { isAdmin: true });
          setAdminAddresses(current => current.filter(address => address.id !== id));
        } else {
          await deleteAddress(id);
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : (isAr ? 'تعذر حذف العنوان' : 'Could not delete address'));
        return;
      }
      if (selectedAddress?.id === id || (selectedAddress as any)?._id === id) {
        const remaining = addresses.filter((a) => a.id !== id && (a as any)._id !== id);
        setAddress(remaining.find(address => address.isDefault) || remaining[0] || null);
      }
      toast.success(isAr ? 'تم حذف العنوان' : 'Address deleted');
    }
  };

  const handleSetDefault = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (adminAddressPath) {
        await apiPatch(`${adminAddressPath}/${encodeURIComponent(id)}/default`, undefined, { isAdmin: true });
        setAdminAddresses(current => current.map(address => ({ ...address, isDefault: address.id === id })));
      } else {
        await setDefaultAddress(id);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (isAr ? 'تعذر تعيين العنوان الافتراضي' : 'Could not set default address'));
      return;
    }
    toast.success(isAr ? 'تم تعيينه كعنوان افتراضي' : 'Set as default address');
  };

  // -------------------------------------------------------------
  // RENDER 1: GUEST OR NEW ADDRESS CREATION (No Saved Addresses Available)
  // If an address is already confirmed and we are not editing, display confirmed card.
  // Otherwise, show the embedded form.
  // -------------------------------------------------------------
  if (isAdminContext && adminAddressesLoading) {
    return <div role="status" className="h-24 animate-pulse rounded-2xl bg-muted" aria-label={isAr ? 'جارٍ تحميل العناوين' : 'Loading addresses'} />;
  }
  if (isAdminContext && adminAddressesError) {
    return (
      <div className="space-y-3" role="alert">
        <p>{isAr ? 'تعذر تحميل عناوين العميل' : 'Could not load customer addresses'}</p>
        <Button type="button" variant="outline" onClick={() => setAddressReload(value => value + 1)}>
          {isAr ? 'إعادة المحاولة' : 'Retry'}
        </Button>
      </div>
    );
  }
  if (!showSavedAddressesList) {
    if (selectedAddress && selectedAddress.id && selectedAddress.id !== 'draft-address' && !isEditingExisting) {
      return (
        <div className="space-y-6 text-start">
          <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
              <div>
                <h4 className="text-sm font-bold text-emerald-900 dark:text-emerald-100">
                  {isAr ? 'تم تحديد عنوان تقديم الخدمة' : 'Service Address Confirmed'}
                </h4>
                <p className="text-xs text-emerald-700 dark:text-emerald-300 mt-0.5">
                  {isAr
                    ? 'تم حفظ العنوان في مسودة طلبك وسيبقى محفوظاً طوال رحلة الحجز.'
                    : 'Address is saved in your booking draft and will be kept throughout.'}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsEditingExisting(true)}
              className="text-xs border-emerald-500 text-emerald-700 dark:text-emerald-300 shrink-0"
            >
              <Edit2 className="w-3.5 h-3.5 ml-1" />
              <span>{isAr ? 'تعديل العنوان' : 'Edit Address'}</span>
            </Button>
          </div>

          {/* Confirmed Address Card */}
          <div className="p-3.5 sm:p-5 rounded-2xl border-2 border-sky-500 bg-sky-50/50 dark:bg-sky-950/30 shadow-xs ring-1 ring-sky-500/40 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-black text-slate-900 dark:text-white">
                <Home className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-sky-500" />
                {selectedAddress.label ? (isAr ? selectedAddress.label : autoTranslate(selectedAddress.label, 'en')) : (isAr ? 'المنزل' : 'Home')}
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500 text-white">
                {isAr ? 'العنوان المعتمد للطلب' : 'Selected for Booking'}
              </span>
            </div>

            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1 flex-wrap">
              <span className="text-sky-600 dark:text-sky-400 font-bold">
                {isAr ? (selectedAddress.governorateNameSnapshot || selectedAddress.governorate) : autoTranslate(selectedAddress.governorateNameSnapshot || selectedAddress.governorate, 'en')}
              </span>
              <span className="text-slate-400">›</span>
              <span className="text-slate-700 dark:text-slate-300">
                {isAr ? (selectedAddress.cityNameSnapshot || selectedAddress.city) : autoTranslate(selectedAddress.cityNameSnapshot || selectedAddress.city, 'en')}
              </span>
              <span className="text-slate-400">›</span>
              <span className="text-slate-600 dark:text-slate-400 font-normal">
                {isAr ? selectedAddress.area : autoTranslate(selectedAddress.area, 'en')}
              </span>
            </div>

            {(selectedAddress.building || selectedAddress.floor || selectedAddress.apartment) && (
              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Building className="w-3 h-3 text-slate-400" />
                {[
                  selectedAddress.building ? (isAr ? `مبنى ${selectedAddress.building}` : `Bldg ${selectedAddress.building}`) : null,
                  selectedAddress.floor ? (isAr ? `طابق ${selectedAddress.floor}` : `Floor ${selectedAddress.floor}`) : null,
                  selectedAddress.apartment ? (isAr ? `شقة ${selectedAddress.apartment}` : `Apt ${selectedAddress.apartment}`) : null,
                ]
                  .filter(Boolean)
                  .join(' • ')}
              </p>
            )}

            {(selectedAddress.landmark || selectedAddress.notes || selectedAddress.details) && (
              <p className="text-xs text-slate-500 dark:text-slate-400 italic bg-white dark:bg-slate-900/60 p-2.5 rounded-xl border border-slate-100 dark:border-slate-800">
                &ldquo;{selectedAddress.landmark || selectedAddress.notes || selectedAddress.details}&rdquo;
              </p>
            )}
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-4 sm:space-y-6 text-start">
        <div className="p-2.5 sm:p-3.5 rounded-xl sm:rounded-2xl bg-sky-50/80 dark:bg-sky-950/40 border border-sky-200/80 dark:border-sky-800/60 flex items-center gap-2.5 sm:gap-3">
          <MapPin className="w-4 h-4 sm:w-5 sm:h-5 text-sky-600 dark:text-sky-400 shrink-0" />
          <div className="min-w-0">
            <h4 className="text-xs sm:text-sm font-bold text-sky-900 dark:text-sky-100 truncate">
              {isAr ? 'إضافة عنوان جديد للحجز' : 'Add New Service Address'}
            </h4>
            <p className="text-[11px] sm:text-xs text-sky-700 dark:text-sky-300 mt-0.5 line-clamp-1 sm:line-clamp-none">
              {isAr
                ? 'أدخل موقع تقديم الخدمة بدقة وسنقوم بحفظه لراحتك في طلباتك القادمة.'
                : 'Enter your service location details. We will save it for your next bookings.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveAddress} noValidate className="space-y-3 sm:space-y-4 bg-white dark:bg-slate-900 p-3.5 sm:p-5 rounded-xl sm:rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-2xs">
          {!isAuthenticated && !isAdminContext && (
            <div className="p-3 rounded-2xl bg-[#0866C6]/5 dark:bg-[#0866C6]/15 border border-[#0866C6]/20 flex items-center gap-2.5 text-[11px] text-[#0866C6] dark:text-sky-300">
              <ShieldCheck className="w-4 h-4 shrink-0 text-[#0866C6]" />
              <span className="leading-relaxed">
                {isAr
                  ? 'لراحتك وتتبع الفني مباشرة واستلام ضمان الخدمة، سيتم ربط حجزك بحسابك الشخصي في كلينزو عند التأكيد النهائي.'
                  : 'To track your technician live and receive your warranty, your booking will be confirmed through your Cleanzo account.'}
              </span>
            </div>
          )}
          <div className="space-y-2 sm:space-y-2.5">
            {/* Row 1: اسم العميل و رقم الهاتف */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
              <Input
                label={
                  <span className="flex items-center justify-between w-full">
                    <span>{isAr ? 'اسم العميل' : 'Customer Name'}</span>
                    {guestNameInput.trim().length >= 2 && !nameError && (
                      <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1">
                        <Check className="w-3 h-3" />
                        {isAr ? 'الاسم صالح' : 'Valid'}
                      </span>
                    )}
                  </span>
                }
                placeholder={isAr ? 'مثال: أحمد عبد الله' : 'e.g. Ahmed Abdallah'}
                value={guestNameInput}
                onChange={handleGuestNameChange}
                onBlur={handleGuestNameBlur}
                error={nameError || undefined}
                required
              />

              <Input
                label={
                  <span className="flex items-center justify-between w-full">
                    <span>{isAr ? 'رقم الهاتف' : 'Phone'}</span>
                    {guestPhoneInput.trim().length === 11 && !phoneError && (
                      <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1">
                        <Check className="w-3 h-3" />
                        {isAr ? 'الرقم صالح' : 'Valid'}
                      </span>
                    )}
                  </span>
                }
                type="tel"
                inputMode="numeric"
                maxLength={11}
                dir="ltr"
                placeholder={isAr ? 'مثال: 01012345678' : '01012345678'}
                value={guestPhoneInput}
                onChange={handleGuestPhoneChange}
                onBlur={handleGuestPhoneBlur}
                error={phoneError || undefined}
                required
              />
            </div>

            {/* Row 2: المحافظة و المدينة (مساحة واسعة تمنع قص الأسماء) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
              <Select
                label={isAr ? 'المحافظة' : 'Governorate'}
                value={governorateId}
                onChange={(e) => handleGovernorateChange(e.target.value)}
                disabled={isLocationsLoading}
                required
              >
                {activeGovernorates.length === 0 ? (
                  <option value="">{isAr ? 'جاري التحميل...' : 'Loading...'}</option>
                ) : (
                  activeGovernorates.map((gov) => {
                    const gId = gov.id || (gov as any)._id;
                    return (
                      <option key={gId} value={gId}>
                        {isAr ? gov.name : (gov.nameEn || autoTranslate(gov.name, 'en'))}
                      </option>
                    );
                  })
                )}
              </Select>

              <Select
                label={isAr ? 'المدينة / المنطقة' : 'City / District'}
                value={cityId}
                onChange={(e) => setCityId(e.target.value)}
                disabled={activeCities.length === 0}
                required
              >
                {activeCities.length === 0 ? (
                  <option value="">{isAr ? 'اختر المحافظة أولاً' : 'Select gov first'}</option>
                ) : (
                  activeCities.map((city) => {
                    const cId = city.id || (city as any)._id;
                    return (
                      <option key={cId} value={cId}>
                        {isAr ? city.name : (city.nameEn || autoTranslate(city.name, 'en'))}
                      </option>
                    );
                  })
                )}
              </Select>
            </div>

            {/* Row 3: تسمية العنوان و اسم الشارع */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
              <div className="sm:col-span-1">
                <Input
                  label={isAr ? 'تسمية العنوان' : 'Address Label'}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder={isAr ? 'المنزل' : 'Home'}
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <Input
                  label={isAr ? 'الشارع / الحي' : 'Street / District'}
                  placeholder={isAr ? 'شارع النصر، متفرع من عباس العقاد' : 'Street name, district'}
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  required
                />
              </div>
            </div>

            {/* Row 4: رقم المبنى و الطابق و الشقة */}
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              <Input
                label={isAr ? 'رقم المبنى' : 'Building'}
                placeholder="14"
                value={building}
                onChange={(e) => setBuilding(e.target.value)}
              />
              <Input
                label={isAr ? 'الطابق' : 'Floor'}
                placeholder="3"
                value={floor}
                onChange={(e) => setFloor(e.target.value)}
              />
              <Input
                label={isAr ? 'رقم الشقة' : 'Apartment'}
                placeholder="7"
                value={apartment}
                onChange={(e) => setApartment(e.target.value)}
              />
            </div>

            {/* Row 5: علامة مميزة */}
            <div>
              <Input
                label={isAr ? 'علامة مميزة (اختياري)' : 'Landmark (Optional)'}
                placeholder={isAr ? 'بجوار صيدلية النور' : 'Near landmark'}
                value={landmark}
                onChange={(e) => setLandmark(e.target.value)}
              />
            </div>
          </div>

          <div className="pt-1.5 sm:pt-2">
            <Button
              type="submit"
              variant="primary"
              className="w-full h-10 sm:h-11 text-xs sm:text-sm font-bold shadow-md shadow-sky-500/20 rounded-xl"
              disabled={isSubmitting}
            >
              {isSubmitting ? (
                <Loader2 className="w-4 h-4 animate-spin mx-auto" />
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4 ml-1.5" />
                  {isAr ? 'تأكيد واستخدام هذا العنوان' : 'Confirm & Use Address'}
                </>
              )}
            </Button>
          </div>
        </form>
      </div>
    );
  }

  // -------------------------------------------------------------
  // RENDER 2: RETURNING CUSTOMER (With Saved Addresses)
  // -------------------------------------------------------------
  const currentDisplayName = guestNameInput || guestName || selectedAddress?.customerName || user?.name || '';
  const currentDisplayPhone = guestPhoneInput || guestPhone || selectedAddress?.customerPhone || user?.phone || '';

  return (
    <div className="space-y-6 text-start">
      {/* Auto-selected Reassurance Banner for Returning Customer */}
      <div className="p-4 rounded-2xl bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-sky-500/10 border border-emerald-500/30 dark:border-emerald-500/20 shadow-xs space-y-3">
        <div className="flex items-start gap-3">
          <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-sm font-black text-emerald-950 dark:text-emerald-100 flex items-center gap-1.5 flex-wrap">
              <span>{isAr ? 'تم تحديد عنوانك وبياناتك المحفوظة تلقائياً' : 'Saved Address & Info Selected Automatically'}</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white">
                {isAr ? 'جاهز للمتابعة' : 'Ready'}
              </span>
            </h4>
            <p className="text-xs text-emerald-800/80 dark:text-emerald-300/90 mt-1">
              {isAr
                ? 'بياناتك وعنوانك محفوظة ومحددة لطلبك تلقائياً؛ يمكنك المتابعة مباشرة للخطوة التالية بالضغط على زر التالي أدناه!'
                : 'Your address and details are automatically selected; you can proceed to the next step below!'}
            </p>
          </div>
        </div>

        {/* Quick contact and selected address summary pill */}
        <div className="pt-2 border-t border-emerald-500/20 flex flex-wrap items-center gap-2 sm:gap-4 text-xs font-semibold text-slate-700 dark:text-slate-200">
          {currentDisplayName && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-emerald-200 dark:border-emerald-800">
              <User className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{isAr ? `العميل: ${currentDisplayName}` : `Customer: ${currentDisplayName}`}</span>
            </span>
          )}
          {currentDisplayPhone && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-emerald-200 dark:border-emerald-800 dir-ltr">
              <Phone className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{currentDisplayPhone}</span>
            </span>
          )}
          {selectedAddress && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-emerald-200 dark:border-emerald-800">
              <MapPin className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>
                {selectedAddress.label || (isAr ? 'المنزل' : 'Home')}: {selectedAddress.area || selectedAddress.cityNameSnapshot || selectedAddress.city}
              </span>
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between">
        <label className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <MapPin className="w-4 h-4 text-sky-500" />
          <span>{isAr ? 'العناوين المحفوظة' : 'Saved Addresses'}</span>
        </label>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            resetForm();
            setIsModalOpen(true);
          }}
          className="text-xs border-sky-500 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40"
        >
          <Plus className="w-3.5 h-3.5 ml-1" />
          <span>{isAr ? 'إضافة عنوان جديد' : 'Add New Address'}</span>
        </Button>
      </div>

      {/* Saved Addresses List Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {addresses.map((addr) => {
          const addrId = addr.id || (addr as any)._id;
          const isSelected = selectedAddress?.id === addrId || (selectedAddress as any)?._id === addrId;

          return (
            <div
              key={addrId}
              onClick={() => setAddress(addr)}
              className={`p-5 rounded-2xl border-2 cursor-pointer transition-all space-y-3 relative ${
                isSelected
                  ? 'border-sky-500 bg-sky-50/50 dark:bg-sky-950/30 shadow-md ring-1 ring-sky-500/40'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                    {addr.label.includes('عمل') || addr.label.toLowerCase().includes('work') ? (
                      <Briefcase className="w-3.5 h-3.5 text-sky-500" />
                    ) : (
                      <Home className="w-3.5 h-3.5 text-sky-500" />
                    )}
                    {isAr ? addr.label : autoTranslate(addr.label, 'en')}
                  </span>

                  {addr.isDefault && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800 flex items-center gap-1">
                      <Star className="w-2.5 h-2.5 fill-current" />
                      {isAr ? 'افتراضي' : 'Default'}
                    </span>
                  )}
                </div>

                <div
                  className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${
                    isSelected
                      ? 'border-sky-500 bg-sky-500 text-white'
                      : 'border-slate-300 dark:border-slate-600'
                  }`}
                >
                  {isSelected && <div className="w-2 h-2 rounded-full bg-white" />}
                </div>
              </div>

              {/* Geographic Breadcrumb Snapshot */}
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1 flex-wrap">
                <span className="text-sky-600 dark:text-sky-400 font-bold">
                  {isAr ? (addr.governorateNameSnapshot || addr.governorate) : autoTranslate(addr.governorateNameSnapshot || addr.governorate, 'en')}
                </span>
                <span className="text-slate-400">›</span>
                <span className="text-slate-700 dark:text-slate-300">
                  {isAr ? (addr.cityNameSnapshot || addr.city) : autoTranslate(addr.cityNameSnapshot || addr.city, 'en')}
                </span>
                <span className="text-slate-400">›</span>
                <span className="text-slate-600 dark:text-slate-400 font-normal">
                  {isAr ? addr.area : autoTranslate(addr.area, 'en')}
                </span>
              </div>

              {(addr.building || addr.floor || addr.apartment) && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Building className="w-3 h-3 text-slate-400" />
                  {[
                    addr.building ? (isAr ? `مبنى ${addr.building}` : `Bldg ${addr.building}`) : null,
                    addr.floor ? (isAr ? `طابق ${addr.floor}` : `Floor ${addr.floor}`) : null,
                    addr.apartment ? (isAr ? `شقة ${addr.apartment}` : `Apt ${addr.apartment}`) : null,
                  ]
                    .filter(Boolean)
                    .join(' • ')}
                </p>
              )}

              {(addr.landmark || addr.notes || addr.details) && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 italic bg-slate-50 dark:bg-slate-800/60 p-2 rounded-lg">
                  &ldquo;{addr.landmark || addr.notes || addr.details}&rdquo;
                </p>
              )}

              {/* Card Action Controls */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {!addr.isDefault && (
                    <button
                      type="button"
                      onClick={(e) => handleSetDefault(addrId, e)}
                      className="text-[11px] text-slate-500 hover:text-amber-600 dark:hover:text-amber-400 flex items-center gap-1 transition-colors"
                    >
                      <Star className="w-3 h-3" />
                      <span>{isAr ? 'جعله افتراضياً' : 'Set as Default'}</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => handleOpenEdit(addr, e)}
                    className="p-1 rounded text-slate-400 hover:text-sky-600 transition-colors"
                    title={isAr ? 'تعديل العنوان' : 'Edit Address'}
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={(e) => handleDelete(addrId, e)}
                    className="p-1 rounded text-slate-400 hover:text-rose-600 transition-colors"
                    title={isAr ? 'حذف العنوان' : 'Delete Address'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Add / Edit Address Dialog Modal */}
      <Dialog
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          resetForm();
        }}
        title={
          editingAddressId
            ? isAr
              ? 'تعديل بيانات العنوان'
              : 'Edit Address'
            : isAr
            ? 'إضافة عنوان خدمة جديد'
            : 'Add New Service Address'
        }
        description={
          isAr
            ? 'حدد المحافظة والمدينة وتفاصيل الموقع بدقة'
            : 'Select governorate, city and enter detailed address'
        }
      >
        <form onSubmit={handleSaveAddress} className="space-y-3">
          {/* Row 1: اسم العميل و رقم الهاتف */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
            <Input
              label={
                <span className="flex items-center justify-between w-full">
                  <span>{isAr ? 'اسم العميل' : 'Customer Name'}</span>
                  {guestNameInput.trim().length >= 2 && !nameError && (
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1">
                      <Check className="w-3 h-3" />
                      {isAr ? 'الاسم صالح' : 'Valid'}
                    </span>
                  )}
                </span>
              }
              placeholder={isAr ? 'مثال: أحمد عبد الله' : 'e.g. Ahmed Abdallah'}
              value={guestNameInput}
              readOnly={isAdminContext}
              onChange={handleGuestNameChange}
              onBlur={handleGuestNameBlur}
              error={nameError || undefined}
              required
            />

            <Input
              label={
                <span className="flex items-center justify-between w-full">
                  <span>{isAr ? 'رقم الهاتف' : 'Phone'}</span>
                  {guestPhoneInput.trim().length === 11 && !phoneError && (
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1">
                      <Check className="w-3 h-3" />
                      {isAr ? 'الرقم صالح' : 'Valid'}
                    </span>
                  )}
                </span>
              }
              type="tel"
              inputMode="numeric"
              maxLength={11}
              dir="ltr"
              placeholder={isAr ? 'مثال: 01012345678' : '01012345678'}
              value={guestPhoneInput}
              readOnly={isAdminContext}
              onChange={handleGuestPhoneChange}
              onBlur={handleGuestPhoneBlur}
              error={phoneError || undefined}
              required
            />
          </div>

          {/* Row 2: المحافظة و المدينة (مساحة واسعة تمنع قص الأسماء) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
            <Select
              label={isAr ? 'المحافظة' : 'Governorate'}
              value={governorateId}
              onChange={(e) => handleGovernorateChange(e.target.value)}
              required
            >
              {activeGovernorates.length === 0 ? (
                <option value="">{isAr ? 'جاري التحميل...' : 'Loading...'}</option>
              ) : (
                activeGovernorates.map((gov) => {
                  const gId = gov.id || (gov as any)._id;
                  return (
                    <option key={gId} value={gId}>
                      {isAr ? gov.name : (gov.nameEn || gov.name)}
                    </option>
                  );
                })
              )}
            </Select>

            <Select
              label={isAr ? 'المدينة / المنطقة' : 'City / District'}
              value={cityId}
              onChange={(e) => setCityId(e.target.value)}
              disabled={activeCities.length === 0}
              required
            >
              {activeCities.length === 0 ? (
                <option value="">{isAr ? 'اختر المحافظة أولاً' : 'Select gov first'}</option>
              ) : (
                activeCities.map((city) => {
                  const cId = city.id || (city as any)._id;
                  return (
                    <option key={cId} value={cId}>
                      {isAr ? city.name : (city.nameEn || city.name)}
                    </option>
                  );
                })
              )}
            </Select>
          </div>

          {/* Row 3: تسمية العنوان و اسم الشارع */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
            <div className="sm:col-span-1">
              <Input
                label={isAr ? 'تسمية العنوان' : 'Address Label'}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={isAr ? 'المنزل' : 'Home'}
                required
              />
            </div>
            <div className="sm:col-span-2">
              <Input
                label={isAr ? 'الشارع / الحي' : 'Street / District'}
                value={area}
                onChange={(e) => setArea(e.target.value)}
                placeholder={isAr ? 'اسم الشارع والحي' : 'Street name and district'}
                required
              />
            </div>
          </div>

          {/* Row 4: رقم المبنى و الطابق و الشقة */}
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            <Input
              label={isAr ? 'رقم المبنى' : 'Building'}
              placeholder="14"
              value={building}
              onChange={(e) => setBuilding(e.target.value)}
            />
            <Input
              label={isAr ? 'الطابق' : 'Floor'}
              placeholder="3"
              value={floor}
              onChange={(e) => setFloor(e.target.value)}
            />
            <Input
              label={isAr ? 'رقم الشقة' : 'Apartment'}
              placeholder="7"
              value={apartment}
              onChange={(e) => setApartment(e.target.value)}
            />
          </div>

          {/* Row 5: علامة مميزة */}
          <div>
            <Input
              label={isAr ? 'علامة مميزة (اختياري)' : 'Landmark (Optional)'}
              placeholder={isAr ? 'بجوار صيدلية...' : 'Near landmark...'}
              value={landmark}
              onChange={(e) => setLandmark(e.target.value)}
            />
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setIsModalOpen(false);
                resetForm();
              }}
            >
              {t.common.cancel}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={isSubmitting || !area.trim()}>
              {isSubmitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : editingAddressId ? (
                isAr ? 'تحديث العنوان' : 'Update Address'
              ) : (
                isAr ? 'حفظ واختيار' : 'Save & Select'
              )}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
