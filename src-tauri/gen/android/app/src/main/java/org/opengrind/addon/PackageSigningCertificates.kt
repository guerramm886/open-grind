package org.opengrind.addon

import android.content.pm.PackageManager
import android.os.Build
import java.security.MessageDigest

fun PackageManager.signingCertificates() =
	AddonGate.SigningCertificates { packageName, sha256 ->
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
			hasSigningCertificate(packageName, sha256, PackageManager.CERT_INPUT_SHA256)
		} else {
			// Android 7–8: compare the SHA-256 of each old-style signature.
			try {
				@Suppress("DEPRECATION")
				val signatures = getPackageInfo(packageName, PackageManager.GET_SIGNATURES).signatures
				signatures.orEmpty().any { signature ->
					MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()).contentEquals(sha256)
				}
			} catch (e: PackageManager.NameNotFoundException) {
				false
			}
		}
	}
