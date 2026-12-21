import type { PageProps } from "keycloakify/login/pages/PageProps";
import type { I18n } from "../i18n";
import type { KcContext } from "../KcContext";

export type Props<Id extends KcContext["pageId"]> = PageProps<Extract<KcContext, { pageId: Id }>, I18n>;
