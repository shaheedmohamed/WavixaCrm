<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\AppRelease;

/**
 * Public (throttled) endpoint the mobile app polls to learn whether a newer
 * APK exists. Deliberately unauthenticated — the update gate runs before
 * login, so it must not depend on a sanctum token.
 */
class AppReleaseController extends Controller
{
    public function latest()
    {
        $release = AppRelease::latest();

        if (! $release) {
            return response()->json(['release' => null]);
        }

        // ABI splits — sibling files named <file>-arm64.apk / -armv7.apk
        // staged by the release script. Devices pull their ABI's ~3x-lighter
        // APK instead of universal. Shas are cached — hashing per poll would
        // re-read ~50MB every request.
        $splits = [];
        foreach (['arm64', 'armv7'] as $abi) {
            $abiName = preg_replace('/\.apk$/', "-{$abi}.apk", $release->file_name);
            $abiPath = '/var/www/WavixaCRM/apk/' . $abiName;
            if ($abiName === $release->file_name || ! is_file($abiPath)) {
                continue;
            }
            $splits["apk_url_{$abi}"] = 'https://crm.wavixa.net/apk/' . $abiName;
            $splits["size_bytes_{$abi}"] = filesize($abiPath) ?: null;
            $splits["sha256_{$abi}"] = \Illuminate\Support\Facades\Cache::remember(
                "apk-sha256:$abiName", 86400, fn () => hash_file('sha256', $abiPath) ?: null
            );
        }

        return response()->json([
            'release' => array_merge([
                'version_code' => $release->version_code,
                'version_name' => $release->version_name,
                'file_name' => $release->file_name,
                'size_bytes' => $release->size_bytes,
                'sha256' => $release->sha256,
                'notes' => $release->notes,
                'mandatory' => $release->mandatory,
                'published_at' => $release->created_at?->toIso8601String(),
                'apk_url' => 'https://crm.wavixa.net/apk/' . $release->file_name,
            ], $splits),
        ]);
    }

    /**
     * Mobile crash/error telemetry — devices POST JS fatal errors and the
     * error-boundary render crash here so we can actually see why the app
     * "يقفل لوحده" in production (Hermes stack + app version + device).
     */
    public function reportError(\Illuminate\Http\Request $request)
    {
        $data = $request->validate([
            'kind' => 'required|string|max:40',
            'message' => 'nullable|string|max:4000',
            'stack' => 'nullable|string|max:9000',
            'app_version' => 'nullable|string|max:40',
            'version_code' => 'nullable|integer',
            'device' => 'nullable|string|max:120',
            'screen' => 'nullable|string|max:120',
        ]);

        try {
            \Illuminate\Support\Facades\Log::error('MOBILE-APP-CRASH', [
                'kind' => $data['kind'],
                'app_version' => $data['app_version'] ?? null,
                'version_code' => $data['version_code'] ?? null,
                'device' => $data['device'] ?? null,
                'screen' => $data['screen'] ?? null,
                'user_id' => $request->user()?->id,
                'message' => mb_substr((string) ($data['message'] ?? ''), 0, 2000),
                'stack' => mb_substr((string) ($data['stack'] ?? ''), 0, 6000),
                'ip' => $request->ip(),
            ]);
        } catch (\Throwable $e) {
            // Logging failure must never break the report endpoint itself.
        }

        return response()->json(['success' => true]);
    }
}
