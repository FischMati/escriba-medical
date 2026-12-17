#include <windows.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Security.Credentials.UI.h>
#include <UserConsentVerifierInterop.h>
#include <string_view>

using namespace winrt::Windows::Security::Credentials::UI;
using Verification = winrt::Windows::Foundation::IAsyncOperation<UserConsentVerificationResult>;

int wmain(int argc, wchar_t** argv) try {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
    if (UserConsentVerifier::CheckAvailabilityAsync().get() != UserConsentVerifierAvailability::Available)
        return 2;
    if (argc == 2 && std::wstring_view(argv[1]) == L"available") return 0;
    if (argc != 3 || std::wstring_view(argv[1]) != L"verify") return 2;
    auto window = reinterpret_cast<HWND>(_wcstoui64(argv[2], nullptr, 10));
    if (!IsWindow(window)) return 2;
    auto verifier = winrt::get_activation_factory<UserConsentVerifier, IUserConsentVerifierInterop>();
    winrt::hstring reason{L"Desbloquear tu bóveda de Escriba Medical"};
    Verification request{nullptr};
    winrt::check_hresult(verifier->RequestVerificationForWindowAsync(
        window, reinterpret_cast<HSTRING>(winrt::get_abi(reason)),
        winrt::guid_of<Verification>(), winrt::put_abi(request)));
    return request.get() == UserConsentVerificationResult::Verified ? 0 : 1;
} catch (...) { return 2; }
