import { format } from "date-fns";
import { es } from "date-fns/locale";

export function formatMediaDuration(seconds: number) {
	const total =
		Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
	const minutes = Math.floor(total / 60);
	const paddedSeconds = String(total % 60).padStart(2, "0");
	if (minutes < 60) return `${minutes}:${paddedSeconds}`;
	const paddedMinutes = String(minutes % 60).padStart(2, "0");
	return `${Math.floor(minutes / 60)}:${paddedMinutes}:${paddedSeconds}`;
}

export function formatTimeRelativeCustom(date: number) {
	if (date < 0) return "";
	const diff = Date.now() - date;
	if (diff < 60 * 1000) return "Ahora";
	else if (diff < 60 * 60 * 1000) {
		const mins = Math.floor(diff / (60 * 1000));
		return `${mins} min`;
	} else if (diff < 24 * 60 * 60 * 1000) {
		const hrs = Math.floor(diff / (60 * 60 * 1000));
		return `${hrs} h`;
	} else if (diff < 2 * 24 * 60 * 60 * 1000) return "Ayer";
	else if (diff < 7 * 24 * 60 * 60 * 1000) {
		const day = format(date, "EEEE", { locale: es });
		return day.charAt(0).toUpperCase() + day.slice(1);
	} else return format(date, "d MMM", { locale: es });
}
