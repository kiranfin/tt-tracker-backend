// Evaluation and comparison of two players from TTR and history (pure functions, no access to myTT).

export function hasAuthError(response: { error?: unknown }) {
    return response.error !== null && response.error !== undefined;
}

export function errorToResponse(error: unknown) {
    if (!error) return null;

    if (error instanceof Error) {
        return {
            name: error.name,
            message: error.message
        };
    }

    return {
        name: "UnknownError",
        message: "Unbekannter Fehler"
    };
}
