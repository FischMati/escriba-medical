import Foundation
import LocalAuthentication

// Only check the owner's presence. No vault material crosses this boundary.
let context = LAContext()
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { exit(2) }
switch CommandLine.arguments.dropFirst().first {
case "available": exit(0)
case "verify":
    context.localizedCancelTitle = "Cancelar"
    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Desbloquear tu bóveda de Escriba Medical") { ok, _ in
        exit(ok ? 0 : 1)
    }
    dispatchMain()
default: exit(2)
}
